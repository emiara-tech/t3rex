//! What the service knows about agents, what it tells them about the window, and what it
//! shows the person about them. Everything here runs on the main loop and never waits.
use super::{Studio, emit, notify};
use crate::control::{Caller, Gone};
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    env,
    path::{Path, PathBuf},
    sync::{atomic::Ordering, mpsc::SyncSender},
    time::{Duration, Instant},
};
use t3rex_core::{
    layout::{Geometry, Id, Tree},
    pty::{self, Request},
    workspace::{Access, Book, Edit, Kind, Place},
};

const CLOSED: &str = "Your pane is closed in T3Rex. Carry on without the window.";
const PAUSED: &str = "The person paused agents in T3Rex. Leave the window alone and carry on without it until they resume.";
pub(super) const ENDED: &str = "That shell has ended. Use another one.";
/// Shells one agent can have open.
const SHELLS: usize = 8;

#[derive(Default)]
pub(super) struct Agents {
    /// What to call the agent in each pane.
    names: HashMap<Id, String>,
    /// The pane the person was in before this one, and when they left it.
    before: Option<(Id, Instant)>,
    /// Calls waiting for the page to read the window.
    pub looks: HashMap<Id, SyncSender<Seen>>,
    shells: HashMap<Id, Shell>,
    notes: BTreeMap<Id, Note>,
    /// What the person did with an agent's requests and panes since its last call.
    pub news: HashMap<Id, Vec<String>>,
    shown: Value,
}

#[derive(Default)]
struct Shell {
    /// Nothing runs here until someone starts a new shell.
    ended: bool,
    /// The person's last key, and the program that had the keyboard.
    typed: Option<(Instant, Option<u32>)>,
    /// That key left something on the line.
    unfinished: bool,
    /// The agent at work here and what it does.
    acting: Option<(Id, String)>,
    asked: Option<Asked>,
    /// The agent whose program waits for the person to type a secret, and that program. The
    /// person has to know what they give it to.
    secret: Option<(Id, String)>,
}

/// A command at the person's prompt. Their Return runs it.
struct Asked {
    agent: Id,
    command: String,
    edited: bool,
    ran: Option<bool>,
    /// About the call that waits for the person.
    gone: Gone,
}

pub(super) struct Note {
    pub agent: Id,
    pub pane: Id,
    pub text: String,
    pub find: Option<String>,
    pub choices: Vec<String>,
    /// The service asks for permission. An agent's own notes replace each other.
    pub consent: bool,
    pub answer: Option<Option<usize>>,
    /// About the call that waits for the answer.
    pub gone: Gone,
}

/// The window as the page shows it.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(super) struct Seen {
    pub focused: bool,
    /// Seconds since the person last pressed a key or clicked.
    pub idle: f64,
    pub tiles: HashMap<Id, Tile>,
    pub screens: HashMap<Id, Screen>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub(super) struct Tile {
    pub status: String,
    pub working: bool,
    pub selection: String,
}

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Screen {
    pub text: String,
    /// How many lines come before and after the text.
    pub above: usize,
    pub below: usize,
    /// A full-screen program is drawing.
    pub full: bool,
    pub bracketed: bool,
    pub app_keys: bool,
    pub found: bool,
    pub mark: Option<u64>,
}

/// How a shell is doing at this moment.
pub(super) struct Pulse {
    pub output: u64,
    pub quiet: Duration,
    pub typed: Option<Instant>,
}

/// What became of a command at the person's prompt.
pub(super) enum Reply {
    Waiting,
    Ran { edited: bool },
    Cleared,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Open {
    kind: Kind,
    #[serde(default)]
    place: Spot,
    pane: Option<String>,
    folder: Option<String>,
    name: Option<String>,
    draft: Option<String>,
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Spot {
    #[default]
    Beside,
    Below,
    Tab,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Arrange {
    layout: Option<String>,
    tab: Option<Value>,
    name: Option<String>,
    focus: Option<String>,
    zoom: Option<String>,
    close: Option<String>,
}

/// What a pane starts with.
struct New<'a> {
    kind: Kind,
    folder: PathBuf,
    access: Access,
    name: Option<&'a str>,
    draft: &'a str,
}

/// What the person's input does to the line at a prompt.
#[derive(Debug, PartialEq)]
enum Stroke {
    Run,
    Clear,
    Write,
    /// Changes what is there, but starts nothing.
    Change,
    /// Moves on the line, or does nothing to it.
    Move,
}

/// Read input that came from the person's hands. A terminal also answers programs by itself,
/// with reports about its colours, cursor, focus and mouse. Those are nobody's keys.
fn stroke(text: &str) -> Option<Stroke> {
    match text.as_bytes() {
        [] | [0x1b, b']' | b'P', _, ..] => return None,
        [0x1b, b'[', .., last] if b"cnRytIOMm".contains(last) => return None,
        _ => {}
    }
    Some(match text {
        "\x03" | "\x15" => Stroke::Clear,
        "\x04" | "\t" | "\x7f" | "\x08" | "\x0b" | "\x17" | "\x1b\x7f" | "\x1b[3~" => {
            Stroke::Change
        }
        "\x01" | "\x05" | "\x0c" | "\x1b" => Stroke::Move,
        // Up and Down bring back an earlier line.
        "\x1b[A" | "\x1b[B" | "\x1bOA" | "\x1bOB" => Stroke::Write,
        _ if text.ends_with(['\r', '\n']) => Stroke::Run,
        _ if text.starts_with('\x1b') && !text.starts_with("\x1b[200~") => Stroke::Move,
        _ => Stroke::Write,
    })
}

/// The shortest name that tells a pane from all others. Long enough not to look like a number.
fn handle(book: &Book, id: Id) -> String {
    let name = id.simple().to_string();
    let same = |other: &Id| {
        let other = other.simple().to_string();
        let pairs = name.bytes().zip(other.bytes());
        pairs.take_while(|(a, b)| a == b).count()
    };
    let shared = book.panes.keys().filter(|&&other| other != id).map(same);
    name[..(shared.max().unwrap_or(0) + 1).clamp(4, name.len())].to_owned()
}

/// Where a person would say a pane is.
fn spot(map: &Geometry, id: Id) -> String {
    let Some(r) = map.panes.get(&id) else {
        return String::new();
    };
    let edge = |end: fn(&t3rex_core::layout::Rect) -> f64| {
        let ends = map.panes.values().map(end);
        ends.fold(0., f64::max) - 1.
    };
    let side = |start: f64, last: bool, names: [&'static str; 2]| match (start < 1., last) {
        (true, true) => "",
        (true, false) => names[0],
        (false, true) => names[1],
        (false, false) => "middle",
    };
    let row = side(r.y, r.y + r.h > edge(|r| r.y + r.h), ["top", "bottom"]);
    let column = side(r.x, r.x + r.w > edge(|r| r.x + r.w), ["left", "right"]);
    let words: Vec<_> = [row, column]
        .into_iter()
        .filter(|w| !w.is_empty())
        .collect();
    words.join(" ")
}

pub(super) fn ago(time: Duration) -> String {
    match time.as_secs() {
        0..5 => "just now".into(),
        s @ 5..90 => format!("{s} s ago"),
        s @ 90..5400 => format!("{} min ago", s / 60),
        s => format!("{} h ago", s / 3600),
    }
}

fn home(path: &Path) -> String {
    let home = env::var_os("HOME").filter(|home| !home.is_empty());
    match home.and_then(|home| path.strip_prefix(home).ok().map(Path::to_owned)) {
        Some(rest) if rest.as_os_str().is_empty() => "~".into(),
        Some(rest) => format!("~/{}", rest.display()),
        None => path.display().to_string(),
    }
}

pub(super) fn lines(count: usize, which: &str) -> String {
    format!("{count} {which} line{}", if count == 1 { "" } else { "s" })
}

/// The text of a pane under a line that says which part of it this is.
pub(super) fn passage(screen: &Screen, what: &str) -> String {
    let text = screen.text.trim_end().trim_start_matches('\n');
    if text.is_empty() {
        return "Nothing is on screen.".into();
    }
    if !screen.full && screen.above + screen.below == 0 {
        return format!("All of its text:\n{text}");
    }
    let mut notes = vec![];
    if screen.full {
        notes.push("a full-screen program".into());
    }
    if screen.above > 0 {
        notes.push(lines(screen.above, "more") + " above");
    }
    if screen.below > 0 {
        notes.push(format!(
            "scrolled back, {} below",
            lines(screen.below, "newer")
        ));
    }
    format!("{what} ({}):\n{text}", notes.join(", "))
}

impl Agents {
    /// The person went from one pane to another.
    pub fn moved(&mut self, from: Option<Id>, to: Option<Id>) {
        if from != to {
            self.before = from.map(|id| (id, Instant::now()));
        }
    }

    pub fn started(&mut self, id: Id) {
        self.shells.entry(id).or_default().ended = false;
    }

    pub fn ended(&mut self, id: Id) {
        self.shells.insert(
            id,
            Shell {
                ended: true,
                ..Shell::default()
            },
        );
    }

    /// The page starts over. It shows nothing yet and will not answer earlier questions.
    pub fn forget_view(&mut self) {
        self.shown = Value::Null;
        self.looks.clear();
    }
}

impl Studio<'_> {
    /// Find the pane a call comes from.
    pub(super) fn recognise(&mut self, caller: &Caller) -> Result<Id> {
        let mut panes = self.book.panes.values();
        let me = match &caller.thread {
            Some(thread) => panes.find(|p| p.thread.as_ref() == Some(thread)),
            None => panes.find(|p| Some(p.id) == caller.pane && p.kind == Kind::Shell),
        };
        let me = me
            .map(|p| p.id)
            .context("You are not in a T3Rex window, so there is nothing to share here. Carry on without it.")?;
        self.welcome(me)?;
        if !caller.name.is_empty() && (caller.thread.is_none() || self.known(me).is_none()) {
            self.meet(me, &caller.name)?;
        }
        Ok(me)
    }

    /// T3 says which provider runs a conversation.
    pub(super) fn introduce(&mut self, id: Id, state: &Value) -> Result<()> {
        let chosen = &state["selection"]["instanceId"];
        let name = state["providers"]
            .as_array()
            .and_then(|all| all.iter().find(|p| p["id"] == *chosen))
            .and_then(|p| p["name"].as_str());
        name.map_or(Ok(()), |name| self.meet(id, name))
    }

    fn meet(&mut self, id: Id, name: &str) -> Result<()> {
        if self.known(id).is_some_and(|known| known == name) {
            return Ok(());
        }
        self.agents.names.insert(id, name.to_owned());
        self.show()
    }

    /// Let a call go on, unless the person paused agents or closed its pane.
    pub(super) fn welcome(&mut self, me: Id) -> Result<()> {
        ensure!(self.book.locate(me).is_some(), CLOSED);
        ensure!(!self.book.paused, PAUSED);
        self.settle();
        Ok(())
    }

    /// The person can answer after a call has given up on them. That becomes news for the
    /// agent before its next request can take the place of the old one.
    fn settle(&mut self) {
        let over = |gone: &Gone| gone.load(Ordering::Relaxed);
        let mut news = vec![];
        for (&id, shell) in &mut self.agents.shells {
            let answered = |a: &mut Asked| a.ran.is_some() && over(&a.gone);
            if let Some(asked) = shell.asked.take_if(answered) {
                let what = match (asked.ran, asked.edited) {
                    (Some(true), false) => "ran",
                    (Some(true), true) => "edited and ran",
                    _ => "cleared",
                };
                let (command, pane) = (asked.command, handle(&self.book, id));
                let text = format!("The person {what} `{command}` in {pane}.");
                news.push((asked.agent, text));
            }
        }
        let answered = |_: &Id, n: &mut Note| !n.consent && n.answer.is_some() && over(&n.gone);
        for (_, note) in self.agents.notes.extract_if(.., answered) {
            let text = match note.answer.flatten() {
                Some(choice) => format!(
                    "To \"{}\" the person answered \"{}\".",
                    note.text, note.choices[choice]
                ),
                None => format!("The person closed \"{}\" without an answer.", note.text),
            };
            news.push((note.agent, text));
        }
        self.tell(news);
    }

    /// Where the pane is that a call works in.
    pub(super) fn at(&self, id: Id) -> Result<(usize, usize)> {
        self.book.locate(id).context("That pane was closed.")
    }

    pub(super) fn called(&self, id: Id) -> String {
        handle(&self.book, id)
    }

    pub(super) fn kind(&self, id: Id) -> Kind {
        self.book.panes[&id].kind
    }

    /// Say why the person does not see a pane now. Empty when it is in view.
    pub(super) fn out_of_view(&self, id: Id) -> String {
        let Some((s, t)) = self.book.locate(id) else {
            return String::new();
        };
        let session = &self.book.sessions[s];
        let tab = &session.tabs[t];
        let why = if self.book.active != Some(session.id) {
            "they are in another project".to_owned()
        } else if session.active != tab.id {
            format!("it is in tab {}", t + 1)
        } else if tab.zoom && tab.focus != id {
            format!("it is behind {}", self.called(tab.focus))
        } else {
            return String::new();
        };
        format!(" The person does not see it now, because {why}.")
    }

    pub(super) fn known(&self, id: Id) -> Option<&String> {
        self.agents.names.get(&id)
    }

    pub(super) fn agent(&self, id: Id) -> String {
        self.known(id).cloned().unwrap_or_else(|| "An agent".into())
    }

    fn matching(&self, me: Id, name: &str) -> Result<Id> {
        let (session, _) = self.book.locate(me).context(CLOSED)?;
        let wanted = name.trim().to_lowercase().replace('-', "");
        ensure!(
            wanted.len() >= 4,
            "Name a pane as look does, such as {}.",
            self.called(me)
        );
        let tabs = &self.book.sessions[session].tabs;
        let mut found = tabs
            .iter()
            .flat_map(|tab| tab.tree.ids())
            .filter(|id| id.simple().to_string().starts_with(&wanted));
        let id = found.next().with_context(|| {
            format!("No open pane here is called {name}. Call look for the current ones.")
        })?;
        ensure!(
            found.next().is_none(),
            "More than one pane starts with {name}. Use the name that look gives."
        );
        Ok(id)
    }

    pub(super) fn find(&self, me: Id, name: &str) -> Result<Id> {
        let id = self.matching(me, name)?;
        ensure!(
            self.book.panes[&id].agents != Access::Hidden,
            "The person keeps {name} private."
        );
        Ok(id)
    }

    /// Whether an agent opened this shell and may still run commands in it.
    fn owns(&self, me: Id, id: Id) -> bool {
        let pane = &self.book.panes[&id];
        pane.kind == Kind::Shell && pane.opener == Some(me) && pane.agents == Access::Run
    }

    /// The pane a person means by "this": where they are, or where they were before they
    /// came to the agent.
    pub(super) fn view(&self, me: Id) -> Option<Id> {
        let (session, _) = self.book.locate(me)?;
        let here = self.book.current()?;
        let known = |id: Id| {
            self.book.locate(id).is_some_and(|at| at.0 == session)
                && self.book.panes[&id].agents != Access::Hidden
        };
        if here != me {
            return Some(here).filter(|&id| known(id));
        }
        let tab = self.book.tab()?.tree.ids();
        let mut others = tab.into_iter().filter(|&id| id != me);
        self.agents
            .before
            .map(|(id, _)| id)
            .filter(|&id| known(id))
            .or_else(|| match (others.next(), others.next()) {
                (Some(id), None) if known(id) => Some(id),
                _ => None,
            })
    }

    /// The shell for a command that is the person's to run: the one they are or were in, the
    /// only one of theirs beside the agent, or a new one.
    pub(super) fn shell_to_ask(&mut self, me: Id, wanted: Option<&str>) -> Result<Id> {
        let theirs = |id: &Id| {
            let pane = &self.book.panes[id];
            let shared = match pane.agents {
                Access::Suggest => true,
                Access::Run => pane.opener.is_none(),
                Access::Hidden => false,
            };
            *id != me && pane.kind == Kind::Shell && shared
        };
        let id = if let Some(name) = wanted {
            let id = self.find(me, name)?;
            ensure!(
                id != me && self.kind(id) == Kind::Shell,
                "Choose a shell other than your own pane."
            );
            id
        } else if let Some(id) = self.view(me).filter(theirs) {
            id
        } else {
            let (s, t) = self.book.locate(me).context(CLOSED)?;
            let mut shells = self.book.sessions[s].tabs[t].tree.ids();
            shells.retain(theirs);
            ensure!(
                shells.len() < 2,
                "Name the shell. Call look to see which the person has."
            );
            match shells.first() {
                Some(&id) => id,
                None => self.shell_beside(me, Access::Suggest)?,
            }
        };
        self.claim(me, id, "")?;
        Ok(id)
    }

    /// The window in words, for an agent that wants to know what is meant by "this".
    pub(super) fn survey(&self, me: Id, seen: &Seen) -> Result<String> {
        let (s, t) = self.book.locate(me).context(CLOSED)?;
        let session = &self.book.sessions[s];
        let known = |id: Id| {
            self.book.locate(id).is_some_and(|at| at.0 == s)
                && self.book.panes[&id].agents != Access::Hidden
        };
        let mut out = format!("You are {}, in tab {}. ", self.called(me), t + 1);
        let here = self.book.current();
        out += &match here {
            _ if self.book.active != Some(session.id) => {
                "The person is in another project right now.".into()
            }
            Some(id) if id == me => "The person is here in your pane.".to_owned(),
            Some(id) if !known(id) => "The person is in a private pane.".into(),
            Some(id) => format!("The person is in {}.", self.called(id)),
            None => String::new(),
        };
        if let Some((id, at)) = self.agents.before
            && known(id)
            && Some(id) != here
        {
            let time = ago(at.elapsed());
            out += &format!(" They left {} {time}.", self.called(id));
        }
        if !seen.focused {
            out += " Another app is in front of T3Rex.";
        }
        if seen.idle >= 60. {
            let time = ago(Duration::from_secs_f64(seen.idle.min(1e6)));
            out += &format!(" They last typed or clicked in T3Rex {time}.");
        }
        out.push('\n');
        for (&id, tile) in &seen.tiles {
            let text: String = tile.selection.trim().chars().take(4000).collect();
            if !text.is_empty() && known(id) {
                let quoted = text.replace('\n', "\n> ");
                out += &format!("They have selected in {}:\n> {quoted}\n", self.called(id));
            }
        }
        out.push('\n');
        out += &self.outline(me, seen)?;
        Ok(out)
    }

    /// The tabs of the agent's session, their layouts and panes.
    pub(super) fn outline(&self, me: Id, seen: &Seen) -> Result<String> {
        let (s, _) = self.book.locate(me).context(CLOSED)?;
        let session = &self.book.sessions[s];
        let mut out = vec![];
        for (i, tab) in session.tabs.iter().enumerate() {
            let mut state = vec![];
            if self.book.active == Some(session.id) && session.active == tab.id {
                state.push("in view".to_owned());
            }
            if tab.zoom {
                state.push(format!("zoomed on {}", self.called(tab.focus)));
            }
            let name = tab.name.as_ref().map(|name| format!(" \"{name}\""));
            let state = if state.is_empty() {
                String::new()
            } else {
                format!(" ({})", state.join(", "))
            };
            out.push(format!(
                "Tab {}{}{state}: {}",
                i + 1,
                name.unwrap_or_default(),
                tab.tree.sketch(&|id| self.called(id))
            ));
            let map = tab.tree.arrange(self.bounds);
            for id in tab.tree.ids() {
                let place = spot(&map, id);
                out.push(format!("  {}", self.portrait(me, id, &place, seen)));
            }
        }
        Ok(out.join("\n"))
    }

    /// One pane in one line.
    pub(super) fn portrait(&self, me: Id, id: Id, place: &str, seen: &Seen) -> String {
        let pane = &self.book.panes[&id];
        let mut words = vec![];
        let by = pane.opener.map(|by| {
            if by == me {
                "you".to_owned()
            } else {
                self.agent(by)
            }
        });
        let state = if id == me {
            words.push("you".to_owned());
            String::new()
        } else if pane.agents == Access::Hidden {
            words.push("the person keeps this pane private".to_owned());
            String::new()
        } else if pane.kind == Kind::Agent {
            let tile = seen.tiles.get(&id);
            words.push(format!(
                "{} conversation \"{}\"",
                self.agent(id),
                pane.title
            ));
            let status = tile.map(|t| t.status.to_lowercase()).unwrap_or_default();
            let draft = (!pane.draft.is_empty()).then(|| "has an unsent draft".to_owned());
            let state = [Some(status).filter(|s| !s.is_empty()), draft];
            state.into_iter().flatten().collect::<Vec<_>>().join(", ")
        } else {
            words.push(match (&by, pane.agents) {
                (_, Access::Suggest) => "the person's shell".to_owned(),
                (Some(by), _) if by == "you" => "your shell".to_owned(),
                (Some(by), _) => format!("a shell {by} opened"),
                (None, _) => "the person's shell, open to agents".to_owned(),
            });
            self.activity(me, id)
        };
        if !place.is_empty() {
            words.push(place.to_owned());
        }
        if pane.agents != Access::Hidden {
            words.push(home(
                &self.folder(id).unwrap_or_else(|_| pane.folder.clone()),
            ));
        }
        let state = if state.is_empty() {
            state
        } else {
            format!(": {state}")
        };
        format!("{}  {}{state}", self.called(id), words.join(", "))
    }

    fn activity(&self, me: Id, id: Id) -> String {
        let shell = self.agents.shells.get(&id);
        let Some(term) = self.terms.get(&id) else {
            return if shell.is_some_and(|s| s.ended) {
                "ended".into()
            } else {
                "not shown yet".into()
            };
        };
        let mut state = vec![match term.pid.and_then(pty::program) {
            Some(program) => format!("running {program}"),
            None => "at the prompt".into(),
        }];
        if let Some(shell) = shell {
            if let Some(asked) = shell.asked.as_ref().filter(|a| a.ran.is_none()) {
                let whose = if asked.agent == me {
                    "your".to_owned()
                } else {
                    format!("{}'s", self.agent(asked.agent))
                };
                state.push(format!("{whose} command waits for the person's Return"));
            } else if self.on_a_line(id) {
                state.push("the person has an unfinished line".into());
            }
            if shell.secret.is_some() {
                state.push("asking the person for a secret".into());
            }
            if let Some((agent, _)) = shell.acting.as_ref().filter(|(agent, _)| *agent != me) {
                state.push(format!("{} is working here", self.agent(*agent)));
            }
        }
        state.join(", ")
    }

    /// Whether the person left something typed at the prompt that is there now.
    fn on_a_line(&self, id: Id) -> bool {
        let group = self.terms.get(&id).and_then(|t| t.pid);
        let shell = self.agents.shells.get(&id).filter(|s| s.unfinished);
        shell
            .and_then(|s| s.typed)
            .is_some_and(|(_, at)| at == group.and_then(pty::foreground))
    }

    /// Follow the person's keys. They decide about a suggested command, and a line they are
    /// writing is theirs.
    pub(super) fn typed(&mut self, id: Id, text: &str) -> Result<()> {
        let Some(stroke) = stroke(text) else {
            return Ok(());
        };
        let pid = self.terms.get(&id).and_then(|t| t.pid);
        let shell = self.agents.shells.entry(id).or_default();
        shell.typed = Some((Instant::now(), pid.and_then(pty::foreground)));
        let done = matches!(stroke, Stroke::Run | Stroke::Clear);
        shell.unfinished = !done && (shell.unfinished || stroke == Stroke::Write);
        if let Some(asked) = shell.asked.as_mut().filter(|a| a.ran.is_none()) {
            if done {
                asked.ran = Some(stroke == Stroke::Run);
                return self.show();
            }
            asked.edited |= stroke != Stroke::Move;
        }
        Ok(())
    }

    /// Send an agent's text to a program.
    pub(super) fn press(&self, id: Id, text: String) -> Result<()> {
        let term = self.terms.get(&id).context("The shell disconnected.")?;
        pty::send(&term.stream, &Request::Input { text })
    }

    /// Whether a command can go to the prompt without getting in the person's way.
    fn free(&self, me: Id, id: Id) -> Result<()> {
        let name = self.called(id);
        let pid = self.terms.get(&id).and_then(|t| t.pid);
        if let Some(program) = pid.and_then(pty::program) {
            bail!(
                "{name} is running {program}. Use another shell, or type to press keys in that program."
            );
        }
        ensure!(
            !self.on_a_line(id),
            "The person has an unfinished line in {name}. Leave it to them."
        );
        let asked = self.agents.shells.get(&id).and_then(|s| s.asked.as_ref());
        if let Some(asked) = asked.filter(|a| a.ran.is_none() && a.agent != me) {
            let agent = self.agent(asked.agent);
            bail!("A command from {agent} waits for the person in {name}.");
        }
        Ok(())
    }

    /// Type a command for an agent. With a call that waits for them, Return is the person's.
    pub(super) fn enter(
        &mut self,
        me: Id,
        id: Id,
        command: &str,
        bracketed: bool,
        suggest: Option<Gone>,
    ) -> Result<()> {
        self.free(me, id)?;
        let mut text = if bracketed {
            format!("\x1b[200~{command}\x1b[201~")
        } else {
            command.to_owned()
        };
        let shell = self.agents.shells.entry(id).or_default();
        if shell.asked.take().is_some_and(|a| a.ran.is_none()) {
            // The agent's earlier command is still on the line.
            text.insert(0, '\x15');
        }
        match suggest {
            Some(gone) => {
                shell.asked = Some(Asked {
                    agent: me,
                    command: command.to_owned(),
                    edited: false,
                    ran: None,
                    gone,
                });
            }
            None => text.push('\r'),
        }
        self.press(id, text)?;
        self.show()
    }

    /// Clear the commands that still wait for the person when the window closes. Nothing would
    /// say whose they are when it opens again.
    pub(super) fn take_back(&self) {
        for (&id, shell) in &self.agents.shells {
            let asked = shell.asked.as_ref();
            if asked.is_some_and(|a| a.ran.is_none() && !a.edited) {
                let _ = self.press(id, "\x15".into());
            }
        }
    }

    /// Reserve a shell for a call, so two agents never type over each other.
    pub(super) fn claim(&mut self, me: Id, id: Id, doing: &str) -> Result<()> {
        let acting = self.agents.shells.get(&id).and_then(|s| s.acting.as_ref());
        if let Some((agent, _)) = acting {
            let who = if *agent == me {
                "Another call of yours".to_owned()
            } else {
                self.agent(*agent)
            };
            bail!(
                "{who} is working in {}. Try again shortly or use another shell.",
                self.called(id)
            );
        }
        let shell = self.agents.shells.entry(id).or_default();
        shell.acting = Some((me, doing.chars().take(80).collect()));
        self.show()
    }

    pub(super) fn release(&mut self, id: Id) -> Result<()> {
        if let Some(shell) = self.agents.shells.get_mut(&id) {
            shell.acting = None;
        }
        self.show()
    }

    pub(super) fn ended(&self, id: Id) -> bool {
        self.agents.shells.get(&id).is_some_and(|s| s.ended)
    }

    /// Look at a shell for a waiting call. None once the shell has ended, or while the window
    /// loads its terminals again.
    pub(super) fn pulse(&self, id: Id) -> Result<Option<Pulse>> {
        self.at(id)?;
        let typed = self.agents.shells.get(&id).and_then(|s| s.typed);
        Ok(self.terms.get(&id).map(|term| Pulse {
            output: term.output,
            quiet: term.heard.elapsed(),
            typed: typed.map(|(at, _)| at),
        }))
    }

    /// Whether a command of this agent still waits for the person.
    pub(super) fn asks(&self, me: Id, id: Id) -> bool {
        let asked = self.agents.shells.get(&id).and_then(|s| s.asked.as_ref());
        asked.is_some_and(|a| a.agent == me && a.ran.is_none())
    }

    /// Tell the call that suggested a command what the person did with it.
    pub(super) fn verdict(&mut self, id: Id) -> Result<Reply> {
        self.at(id)?;
        let shell = self.agents.shells.get_mut(&id).context(ENDED)?;
        let asked = shell.asked.as_ref().context(ENDED)?;
        let reply = match asked.ran {
            None => return Ok(Reply::Waiting),
            Some(true) => Reply::Ran {
                edited: asked.edited,
            },
            Some(false) => Reply::Cleared,
        };
        shell.asked = None;
        Ok(reply)
    }

    /// Mark a shell in which an agent's program waits for a password.
    pub(super) fn secret(&mut self, me: Id, id: Id, on: bool) -> Result<()> {
        let pid = self.terms.get(&id).and_then(|t| t.pid);
        let program = || pid.and_then(pty::program).unwrap_or("This shell".into());
        let next = on.then(|| (me, program()));
        let shell = self.agents.shells.entry(id).or_default();
        if shell.secret != next {
            shell.secret = next;
            self.show()?;
        }
        Ok(())
    }

    /// A call can end before the person has typed the password. Notice when they have.
    pub(super) fn check_secrets(&mut self) -> Result<()> {
        let done: Vec<_> = self
            .agents
            .shells
            .iter()
            .filter(|(_, shell)| shell.secret.is_some())
            .filter(|(id, _)| {
                let term = self.terms.get(id);
                let device = term.and_then(|t| t.pid).and_then(pty::device);
                !device.is_some_and(|device| pty::secret(&device))
            })
            .map(|(&id, _)| id)
            .collect();
        for id in &done {
            self.agents.shells.get_mut(id).unwrap().secret = None;
        }
        if done.is_empty() { Ok(()) } else { self.show() }
    }

    /// Take a shell for a command: the one the agent named, its idle one, or a new one.
    pub(super) fn shell_for(&mut self, me: Id, wanted: Option<&str>, doing: &str) -> Result<Id> {
        let id = match wanted {
            Some(name) if name != "new" => {
                let id = self.find(me, name)?;
                let pane = &self.book.panes[&id];
                ensure!(id != me, "You run in {name} yourself. Use another shell.");
                ensure!(
                    pane.kind == Kind::Shell,
                    "{name} is a conversation. Choose a shell."
                );
                ensure!(
                    pane.agents == Access::Run,
                    "{name} is the person's shell. Use suggest to put the command at their prompt, or leave out pane to use a shell of your own."
                );
                id
            }
            _ => match self.idle_shell(me).filter(|_| wanted.is_none()) {
                Some(id) => id,
                None => self.shell_beside(me, Access::Run)?,
            },
        };
        self.claim(me, id, doing)?;
        Ok(id)
    }

    /// An idle shell of the agent's own. One that the person has in view comes first, then one
    /// beside the agent.
    fn idle_shell(&self, me: Id) -> Option<Id> {
        let (s, t) = self.book.locate(me)?;
        let tabs = &self.book.sessions[s].tabs;
        let order = self.book.tab().into_iter().chain([&tabs[t]]).chain(tabs);
        order.flat_map(|tab| tab.tree.ids()).find(|&id| {
            let shell = self.agents.shells.get(&id);
            let busy = shell.is_some_and(|s| s.acting.is_some());
            self.owns(me, id) && !busy && self.terms.contains_key(&id) && self.free(me, id).is_ok()
        })
    }

    /// Open a shell near an agent where it fits without squeezing what is there.
    fn shell_beside(&mut self, me: Id, access: Access) -> Result<Id> {
        let (s, t) = self.book.locate(me).context(CLOSED)?;
        let tree = &self.book.sessions[s].tabs[t].tree;
        let last = tree.ids().into_iter().rev().find(|&id| self.owns(me, id));
        let source = last.unwrap_or(me);
        let rect = tree.arrange(self.bounds).panes[&source];
        let at = if last.is_none() && rect.w >= 1000. {
            (source, Place::Split)
        } else if rect.h >= 480. {
            (source, Place::Below)
        } else {
            (me, Place::Tab)
        };
        let new = New {
            kind: Kind::Shell,
            folder: self.folder(me)?,
            access,
            name: None,
            draft: "",
        };
        self.add(me, at, new)
    }

    fn add(&mut self, me: Id, (source, place): (Id, Place), new: New) -> Result<Id> {
        let open = |id: &&Id| self.book.locate(**id).is_some();
        let mine = self.book.panes.iter().filter(|(_, p)| p.opener == Some(me));
        ensure!(
            mine.map(|(id, _)| id).filter(open).count() < SHELLS,
            "You already have {SHELLS} panes open. Reuse one, or close one with arrange."
        );
        let mut next = self.book.clone();
        let id = next.aside(|book| {
            let id = book.insert(source, new.kind, place, new.folder, new.draft)?;
            let pane = book.panes.get_mut(&id).unwrap();
            (pane.opener, pane.agents) = (Some(me), new.access);
            if let Some(name) = new.name {
                book.entitle(id, name)?;
            }
            Ok(id)
        })?;
        self.save(next)?;
        self.changed(false)?;
        Ok(id)
    }

    pub(super) fn open(&mut self, me: Id, ask: &Open) -> Result<Id> {
        ensure!(
            ask.draft.is_none() || ask.kind == Kind::Agent,
            "Only an agent conversation takes a draft."
        );
        ensure!(
            ask.name.is_none() || ask.place == Spot::Tab,
            "Only a new tab takes a name."
        );
        let source = match &ask.pane {
            Some(name) => self.matching(me, name)?,
            None => me,
        };
        let place = match ask.place {
            Spot::Beside => Place::Split,
            Spot::Below => Place::Below,
            Spot::Tab => Place::Tab,
        };
        // Where a private pane works is private too.
        let private = self.book.panes[&source].agents == Access::Hidden;
        let base = self.folder(if private { me } else { source })?;
        let folder = match ask
            .folder
            .as_deref()
            .map(str::trim)
            .filter(|f| !f.is_empty())
        {
            Some(path) => match path.strip_prefix('~').zip(env::var_os("HOME")) {
                Some((rest, home)) => Path::new(&home).join(rest.trim_start_matches('/')),
                None => base.join(path),
            },
            None => base,
        };
        let folder = folder
            .canonicalize()
            .ok()
            .filter(|dir| dir.is_dir())
            .with_context(|| format!("There is no folder {}.", folder.display()))?;
        let new = New {
            kind: ask.kind,
            folder,
            access: if ask.kind == Kind::Shell {
                Access::Run
            } else {
                Access::default()
            },
            name: ask.name.as_deref(),
            draft: ask.draft.as_deref().unwrap_or_default(),
        };
        self.add(me, (source, place), new)
    }

    /// Change the layout. The person's focus and zoom move only when that was asked for.
    pub(super) fn arrange(&mut self, me: Id, ask: &Arrange, typing: bool) -> Result<()> {
        let (s, mine) = self.book.locate(me).context(CLOSED)?;
        let session = &self.book.sessions[s];
        let target = match &ask.tab {
            None => Some(&session.tabs[mine]),
            Some(Value::String(name)) if name == "new" => None,
            Some(value) => {
                let text = value
                    .as_str()
                    .map_or_else(|| value.to_string(), str::to_owned);
                let number = text.trim().parse::<usize>().ok();
                let tab = number.and_then(|n| session.tabs.get(n.checked_sub(1)?));
                Some(tab.with_context(|| {
                    format!("There is no tab {text}. Give its number or \"new\".")
                })?)
            }
        };
        ensure!(
            target.is_some() || ask.layout.is_some(),
            "Give the layout of the new tab. It can be a single pane."
        );
        let (session, target) = (session.id, target.map(|tab| (tab.id, tab.focus)));
        let mut next = self.book.clone();
        next.aside(|book| {
            let mut named = target.map(|(_, pane)| pane);
            if let Some(layout) = &ask.layout {
                let tree = Tree::from_sketch(layout, &|name| self.matching(me, name))?;
                named = tree.ids().first().copied();
                book.reshape(session, target.map(|(tab, _)| tab), tree)?;
            }
            if let (Some(pane), Some(name)) = (named, &ask.name) {
                book.entitle(pane, name)?;
            }
            Ok(())
        })?;
        let mut closed = None;
        if let Some(name) = &ask.close {
            let id = self.find(me, name)?;
            ensure!(
                id != me,
                "That is your own pane. Leave closing it to the person."
            );
            ensure!(
                self.book.current() != Some(id),
                "The person is in {name}. Leave closing it to them."
            );
            ensure!(
                !self.submissions.contains_key(&id),
                "{name} is sending a message. Try again shortly."
            );
            let folder = self.folder(id)?;
            next.panes.get_mut(&id).unwrap().folder = folder;
            next.aside(|book| book.edit(Edit::Close { id }, self.bounds))?;
            closed = Some(self.book.panes[&id].title.clone());
        }
        let focus = ask.focus.is_some() || ask.zoom.is_some();
        if focus {
            ensure!(
                !typing,
                "The person is typing, so their view stays as it is. Nothing changed. Use point to show them something."
            );
            ensure!(
                self.book.active == Some(session),
                "The person is in another project. Nothing changed."
            );
        }
        if let Some(name) = &ask.focus {
            next.focus(self.matching(me, name)?)?;
        }
        if let Some(name) = &ask.zoom {
            let on = name != "none";
            if on {
                next.focus(self.matching(me, name)?)?;
            }
            if next.tab().is_some_and(|tab| tab.zoom != on) {
                next.edit(Edit::Zoom, self.bounds)?;
            }
        }
        ensure!(
            next != self.book || ask.layout.is_some() || focus,
            "Say what to change: layout, name, focus, zoom or close."
        );
        self.save(next)?;
        self.changed(focus)?;
        if let Some(title) = closed {
            notify(format!(
                "{} closed {title}. Ctrl B then U brings it back.",
                self.agent(me)
            ))?;
        }
        Ok(())
    }

    /// Put a note on a pane. An agent has one at a time.
    pub(super) fn leave(&mut self, note: Note) -> Result<Id> {
        if !note.consent {
            let agent = note.agent;
            self.agents
                .notes
                .retain(|_, old| old.consent || old.agent != agent);
        }
        let id = Id::new_v4();
        self.agents.notes.insert(id, note);
        self.show()?;
        Ok(id)
    }

    /// The answer to a note, once there is one. Taking it removes the note.
    pub(super) fn reply(&mut self, id: Id) -> Option<Option<usize>> {
        let Some(note) = self.agents.notes.get(&id) else {
            return Some(None);
        };
        let answer = note.answer?;
        self.agents.notes.remove(&id);
        Some(answer)
    }

    pub(super) fn withdraw(&mut self, gone: impl Fn(Id, &Note) -> bool) -> Result<()> {
        self.agents.notes.retain(|&id, note| !gone(id, note));
        self.show()
    }

    /// The person picked a choice, or closed the note.
    pub(super) fn answered(&mut self, id: Id, choice: Option<usize>) -> Result<()> {
        if let Some(note) = self.agents.notes.get_mut(&id) {
            if note.choices.is_empty() {
                self.agents.notes.remove(&id);
            } else {
                note.answer = Some(choice.filter(|&i| i < note.choices.len()));
            }
        }
        self.show()
    }

    /// What to tell agents about panes of theirs that the person is about to close.
    pub(super) fn losses(&self, next: &Book) -> Vec<(Id, String)> {
        let gone = |id: Id| self.book.locate(id).is_some() && next.locate(id).is_none();
        let panes = self.book.panes.values().filter(|pane| gone(pane.id));
        panes
            .filter_map(|pane| {
                let text = format!("The person closed {}.", self.called(pane.id));
                pane.opener.map(|agent| (agent, text))
            })
            .collect()
    }

    pub(super) fn tell(&mut self, news: Vec<(Id, String)>) {
        for (agent, text) in news {
            self.agents.news.entry(agent).or_default().push(text);
        }
    }

    pub(super) fn tidy(&mut self) {
        let open = |id: &Id| self.book.locate(*id).is_some();
        let agents = &mut self.agents;
        agents.shells.retain(|id, _| open(id));
        agents.news.retain(|id, _| open(id));
        agents
            .names
            .retain(|id, _| self.book.panes.contains_key(id));
        // An agent that has to leave the window alone cannot take down its notes.
        let paused = self.book.paused;
        agents
            .notes
            .retain(|_, note| !paused && open(&note.pane) && open(&note.agent));
    }

    /// Tell the page what agents do, so the person sees it where it happens.
    pub(super) fn show(&mut self) -> Result<()> {
        let mut panes = BTreeMap::new();
        for (&id, pane) in &self.book.panes {
            if self.book.locate(id).is_none() {
                continue;
            }
            let shell = self.agents.shells.get(&id);
            let asked = shell
                .and_then(|s| s.asked.as_ref())
                .filter(|a| a.ran.is_none());
            let secret = shell.and_then(|s| s.secret.as_ref());
            let acting = shell.and_then(|s| s.acting.as_ref());
            // A shell that an agent opened for the person is not the agent's.
            let theirs = pane.kind == Kind::Shell && pane.agents != Access::Run;
            let (agent, doing, asks) = if let Some(asked) = asked {
                (asked.agent, asked.command.as_str(), "run")
            } else if let Some((agent, program)) = secret {
                (*agent, program.as_str(), "secret")
            } else if let Some((agent, doing)) = acting {
                (*agent, doing.as_str(), "")
            } else if let Some(agent) = pane.opener.filter(|_| !theirs) {
                (agent, "", "")
            } else {
                continue;
            };
            panes.insert(
                id,
                json!({"by":self.agent(agent),"doing":doing,"asks":asks}),
            );
        }
        let notes: Vec<_> = self
            .agents
            .notes
            .iter()
            .filter(|(_, note)| note.answer.is_none())
            .map(|(id, note)| {
                json!({"id":id,"pane":note.pane,"by":self.agent(note.agent),"text":note.text,
                    "find":note.find,"choices":note.choices})
            })
            .collect();
        let nothing = self.agents.shown.is_null() && panes.is_empty() && notes.is_empty();
        let next = json!({"op":"agents","panes":panes,"notes":notes});
        if !nothing && self.agents.shown != next {
            emit(&next)?;
            self.agents.shown = next;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use t3rex_core::layout::Rect;

    #[test]
    fn only_the_persons_keys_count_and_they_say_what_becomes_of_the_line() {
        for (text, does) in [
            ("a", Stroke::Write),
            ("é", Stroke::Write),
            ("\x12", Stroke::Write),
            ("\x1b[A", Stroke::Write),
            ("\x1b[200~ls\nls\x1b[201~", Stroke::Write),
            ("\r", Stroke::Run),
            ("ls\r", Stroke::Run),
            ("\x03", Stroke::Clear),
            ("\x7f", Stroke::Change),
            ("\t", Stroke::Change),
            // The line stays unless it is empty.
            ("\x04", Stroke::Change),
            ("\x1b", Stroke::Move),
            ("\x1b[1;5C", Stroke::Move),
            ("\x1bb", Stroke::Move),
        ] {
            assert_eq!(stroke(text), Some(does), "{text:?}");
        }
        for answer in [
            "",
            "\x1b[?1;2c",
            "\x1b[24;80R",
            "\x1b[I",
            "\x1b[O",
            "\x1b[<0;10;12M",
            "\x1b[<0;10;12m",
            "\x1b[?2026;2$y",
            "\x1b]11;rgb:1212/1515/1b1b\x1b\\",
            "\x1bP1$r0m\x1b\\",
        ] {
            assert_eq!(stroke(answer), None, "{answer:?}");
        }
    }

    #[test]
    fn panes_are_named_by_the_shortest_distinct_prefix_and_place() {
        let mut book = Book::default();
        let a = book.open("/tmp".into(), false);
        let right = book
            .insert(a, Kind::Agent, Place::Split, "/tmp".into(), "")
            .unwrap();
        let below = book
            .insert(a, Kind::Shell, Place::Below, "/tmp".into(), "")
            .unwrap();
        for &id in book.panes.keys() {
            let name = handle(&book, id);
            assert!(name.len() >= 4);
            let same = book
                .panes
                .keys()
                .filter(|id| id.simple().to_string().starts_with(&name));
            assert_eq!(same.count(), 1);
        }
        let map = book.tab().unwrap().tree.arrange(Rect::window(1200., 800.));
        assert_eq!(spot(&map, a), "top left");
        assert_eq!(spot(&map, below), "bottom left");
        assert_eq!(spot(&map, right), "right");
        assert_eq!(spot(&Tree::leaf(a).arrange(Rect::window(9., 9.)), a), "");
    }
}

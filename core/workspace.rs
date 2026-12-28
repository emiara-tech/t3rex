use crate::layout::{Edge, Geometry, Id, Rect, Tree};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    path::{Path, PathBuf},
};

pub const FORMAT: u32 = 1;
pub const MAX_DRAFT: usize = 512 * 1024;
const DEFAULT_FONT: u8 = 14;
const FONT_RANGE: std::ops::RangeInclusive<u8> = 11..=24;

fn default_font() -> u8 {
    DEFAULT_FONT
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Shell,
    Agent,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Place {
    Tab,
    Split,
    Below,
    Here,
}

/// What agents may do in a pane.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    /// Read it. In a shell, also type a command that waits for the person's Return.
    #[default]
    Suggest,
    /// Run commands and type into programs. The shells agents open for their work start here.
    Run,
    /// Only see that it exists.
    Hidden,
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Pane {
    pub id: Id,
    pub kind: Kind,
    pub folder: PathBuf,
    pub title: String,
    pub thread: Option<String>,
    pub draft: String,
    /// Written before dispatch. A crash between sending and acknowledging a turn
    /// must not look like an ordinary unsent draft when the workspace reopens.
    #[serde(default)]
    pub unconfirmed: bool,
    #[serde(default)]
    pub preferences: Option<serde_json::Value>,
    #[serde(default)]
    pub started: bool,
    #[serde(default)]
    pub agents: Access,
    /// The pane whose agent opened this one.
    #[serde(default)]
    pub opener: Option<Id>,
}

impl Pane {
    fn new(kind: Kind, folder: PathBuf) -> Self {
        let title = match kind {
            Kind::Agent => "New agent".into(),
            Kind::Shell => label(&folder),
        };
        Self {
            id: Id::new_v4(),
            kind,
            folder,
            title,
            thread: None,
            draft: String::new(),
            unconfirmed: false,
            preferences: None,
            started: false,
            agents: Access::default(),
            opener: None,
        }
    }

    pub fn append(&mut self, text: &str) -> Result<()> {
        ensure!(self.kind == Kind::Agent, "Select an agent pane.");
        if text.is_empty() {
            return Ok(());
        }
        let gap = if self.draft.is_empty() { "" } else { "\n\n" };
        ensure!(
            self.draft.len() + gap.len() + text.len() <= MAX_DRAFT,
            "Draft exceeds 512 KiB. Shorten the selection."
        );
        self.draft.push_str(gap);
        self.draft.push_str(text);
        Ok(())
    }
}

fn label(folder: &Path) -> String {
    folder
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("/")
        .to_owned()
}

fn tidy(name: &str) -> Option<String> {
    let text: String = name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(100)
        .collect();
    (!text.is_empty()).then_some(text)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Tab {
    pub id: Id,
    pub name: Option<String>,
    pub tree: Tree,
    pub focus: Id,
    pub zoom: bool,
}

impl Tab {
    fn new(focus: Id) -> Self {
        Self {
            id: Id::new_v4(),
            name: None,
            tree: Tree::leaf(focus),
            focus,
            zoom: false,
        }
    }

    pub fn geometry(&self, rect: Rect) -> Geometry {
        if self.zoom {
            Tree::leaf(self.focus).arrange(rect)
        } else {
            self.tree.arrange(rect)
        }
    }

    fn split(&mut self, target: Id, next: Id, edge: Edge, ratio: f64) -> Result<()> {
        self.tree.split(target, next, edge, ratio)?;
        self.focus = next;
        self.zoom = false;
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Session {
    pub id: Id,
    pub name: String,
    pub root: PathBuf,
    pub tabs: Vec<Tab>,
    pub active: Id,
}

impl Session {
    pub fn tab(&self) -> &Tab {
        self.tabs.iter().find(|t| t.id == self.active).unwrap()
    }
    fn index(&self) -> usize {
        self.tabs.iter().position(|t| t.id == self.active).unwrap()
    }

    fn insert(&mut self, tab: Tab, at: usize) {
        self.active = tab.id;
        self.tabs.insert(at.min(self.tabs.len()), tab);
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Closed {
    pub pane: Id,
    session: Id,
    name: String,
    root: PathBuf,
    slot: usize,
    tab: Tab,
    remainder: Option<Tree>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Book {
    pub format: u32,
    #[serde(default = "default_font")]
    pub font_size: u8,
    pub sessions: Vec<Session>,
    pub active: Option<Id>,
    pub panes: BTreeMap<Id, Pane>,
    pub closed: Vec<Closed>,
    // Inbox identifiers make a crash between atomic save and unlink idempotent.
    #[serde(default)]
    pub handoffs: Vec<Id>,
    /// The person has asked agents to leave the window alone.
    #[serde(default)]
    pub paused: bool,
}

impl Default for Book {
    fn default() -> Self {
        Self {
            format: FORMAT,
            font_size: DEFAULT_FONT,
            sessions: vec![],
            active: None,
            panes: BTreeMap::new(),
            closed: vec![],
            handoffs: vec![],
            paused: false,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Edit {
    Session {
        id: Id,
    },
    Tab {
        id: Id,
    },
    Focus {
        id: Id,
    },
    Zoom,
    TextSize {
        delta: i8,
    },
    Swap {
        target: Option<Id>,
    },
    Rotate,
    Navigate {
        edge: Edge,
        #[serde(default)]
        resize: bool,
    },
    Resize {
        id: Id,
        ratio: f64,
    },
    Cycle {
        delta: i32,
        #[serde(default)]
        tabs: bool,
    },
    Lift,
    Join {
        tab: Option<Id>,
    },
    Move {
        id: Id,
        target: Id,
        edge: Edge,
    },
    Reorder {
        tab: Id,
        index: usize,
    },
    Rename {
        name: String,
        #[serde(default)]
        session: bool,
    },
    Close {
        id: Id,
    },
    Reopen {
        id: Option<Id>,
    },
    Agents {
        id: Id,
        access: Access,
    },
    Pause {
        on: bool,
    },
}

impl Book {
    pub fn validate(&self) -> Result<()> {
        ensure!(self.format == FORMAT, "Unsupported workspace version.");
        ensure!(FONT_RANGE.contains(&self.font_size), "Invalid text size.");
        let mut seen = HashSet::new();
        let mut mounted = HashSet::new();
        let mut threads = HashSet::new();
        ensure!(
            self.active.is_some() == !self.sessions.is_empty(),
            "Wrong active session"
        );
        if let Some(active) = self.active {
            ensure!(
                self.sessions.iter().any(|s| s.id == active),
                "Missing session"
            );
        }
        for session in &self.sessions {
            ensure!(
                seen.insert(session.id) && session.root.is_absolute(),
                "Invalid session"
            );
            ensure!(
                session.tabs.iter().any(|t| t.id == session.active),
                "Missing tab"
            );
            for tab in &session.tabs {
                ensure!(
                    seen.insert(tab.id) && tab.tree.contains(tab.focus),
                    "Invalid focused pane"
                );
                tab.tree.validate(&mut seen, 0)?;
                mounted.extend(tab.tree.ids());
            }
        }
        for closed in &self.closed {
            ensure!(seen.insert(closed.pane), "Duplicate closed pane");
            ensure!(
                closed.root.is_absolute() && closed.tab.tree.contains(closed.pane),
                "Invalid closed pane"
            );
            mounted.insert(closed.pane);
        }
        ensure!(
            mounted.len() == self.panes.len(),
            "Incomplete pane registry"
        );
        for (&id, pane) in &self.panes {
            ensure!(
                pane.id == id && mounted.contains(&id) && pane.folder.is_absolute(),
                "Invalid pane"
            );
            ensure!(pane.draft.len() <= MAX_DRAFT, "Oversized draft");
            if let Some(thread) = &pane.thread {
                ensure!(
                    pane.kind == Kind::Agent && !thread.is_empty() && threads.insert(thread),
                    "Invalid or duplicate conversation"
                );
            }
        }
        Ok(())
    }

    pub fn session(&self) -> Option<&Session> {
        self.sessions.iter().find(|s| Some(s.id) == self.active)
    }

    pub fn tab(&self) -> Option<&Tab> {
        self.session().map(Session::tab)
    }
    pub fn current(&self) -> Option<Id> {
        self.tab().map(|t| t.focus)
    }

    fn selected(&self) -> Result<(usize, usize)> {
        let s = self
            .sessions
            .iter()
            .position(|s| Some(s.id) == self.active)
            .context("Open a project first.")?;
        Ok((s, self.sessions[s].index()))
    }

    pub fn locate(&self, id: Id) -> Option<(usize, usize)> {
        self.sessions.iter().enumerate().find_map(|(s, session)| {
            session
                .tabs
                .iter()
                .position(|tab| tab.tree.contains(id))
                .map(|t| (s, t))
        })
    }

    pub fn focus(&mut self, id: Id) -> Result<()> {
        let (s, t) = self.locate(id).context("Pane is no longer open.")?;
        let session = &mut self.sessions[s];
        self.active = Some(session.id);
        session.active = session.tabs[t].id;
        session.tabs[t].focus = id;
        Ok(())
    }

    pub fn open(&mut self, root: PathBuf, duplicate: bool) -> Id {
        self.open_with(root, duplicate, Kind::Shell)
    }

    pub fn open_with(&mut self, root: PathBuf, duplicate: bool, kind: Kind) -> Id {
        if !duplicate && let Some(session) = self.sessions.iter().find(|s| s.root == root) {
            self.active = Some(session.id);
            return session.tab().focus;
        }
        let pane = Pane::new(kind, root.clone());
        let id = pane.id;
        self.panes.insert(id, pane);
        let tab = Tab::new(id);
        let session = Session {
            id: Id::new_v4(),
            name: label(&root),
            root,
            active: tab.id,
            tabs: vec![tab],
        };
        self.active = Some(session.id);
        self.sessions.push(session);
        id
    }

    pub fn insert(
        &mut self,
        source: Id,
        kind: Kind,
        place: Place,
        folder: PathBuf,
        text: &str,
    ) -> Result<Id> {
        self.focus(source)?;
        let (s, t) = self.selected()?;
        let session = &mut self.sessions[s];
        let tab = &mut session.tabs[t];
        if kind == Kind::Agent && place == Place::Here {
            let peers: Vec<_> = tab
                .tree
                .ids()
                .into_iter()
                .filter(|&id| id != source && self.panes[&id].kind == Kind::Agent)
                .collect();
            if let [id] = &peers[..] {
                let pane = self.panes.get_mut(id).unwrap();
                if same_checkout(&pane.folder, &folder) {
                    pane.append(text)?;
                    tab.focus = *id;
                    return Ok(*id);
                }
            }
        }
        let mut pane = Pane::new(kind, folder);
        if !text.is_empty() {
            pane.append(text)?;
        }
        let id = pane.id;
        if place == Place::Tab {
            session.insert(Tab::new(id), t + 1);
        } else {
            let edge = if place == Place::Below {
                Edge::Down
            } else {
                Edge::Right
            };
            let ratio = match (edge, self.panes[&source].kind, kind) {
                (Edge::Right, Kind::Shell, Kind::Agent) => 0.43,
                (Edge::Right, Kind::Agent, Kind::Shell) => 0.57,
                _ => 0.5,
            };
            tab.split(source, id, edge, ratio)?;
        }
        self.panes.insert(id, pane);
        Ok(id)
    }

    pub fn resume(&mut self, source: Id, thread: String) -> Result<Id> {
        ensure!(
            !thread.trim().is_empty() && thread.len() <= 512,
            "Missing thread ID."
        );
        if let Some((&id, _)) = self
            .panes
            .iter()
            .find(|(_, p)| p.thread.as_ref() == Some(&thread))
        {
            if self.locate(id).is_none() {
                self.reopen(Some(id))?;
            }
            self.focus(id)?;
            return Ok(id);
        }
        let root = self
            .panes
            .get(&source)
            .context("Source pane closed.")?
            .folder
            .clone();
        let id = self.insert(source, Kind::Agent, Place::Tab, root, "")?;
        self.panes.get_mut(&id).unwrap().thread = Some(thread);
        Ok(id)
    }

    /// Make a change on an agent's behalf. The person's session, tab, focus and zoom
    /// stay as they are wherever those panes still exist.
    pub fn aside<T>(&mut self, change: impl FnOnce(&mut Self) -> Result<T>) -> Result<T> {
        let before = self.clone();
        let result = change(self)?;
        for session in &mut self.sessions {
            let Some(old) = before.sessions.iter().find(|s| s.id == session.id) else {
                continue;
            };
            if session.tabs.iter().any(|t| t.id == old.active) {
                session.active = old.active;
            }
            for tab in &mut session.tabs {
                if let Some(old) = old.tabs.iter().find(|t| t.id == tab.id)
                    && tab.tree.contains(old.focus)
                {
                    tab.focus = old.focus;
                    tab.zoom = old.zoom && matches!(tab.tree, Tree::Split { .. });
                }
            }
        }
        if self.sessions.iter().any(|s| Some(s.id) == before.active) {
            self.active = before.active;
        }
        // Their keyboard stays in the same pane, also when that is in another tab now.
        if let Some(here) = before.current().filter(|&id| self.locate(id).is_some()) {
            self.focus(here)?;
        }
        Ok(result)
    }

    /// Give a tab a new shape. Panes from other tabs in the session move in. A pane that is
    /// already there has to be part of the shape, so none can vanish by omission.
    pub fn reshape(&mut self, session: Id, tab: Option<Id>, tree: Tree) -> Result<()> {
        let ids = tree.ids();
        let named: HashSet<_> = ids.iter().copied().collect();
        ensure!(named.len() == ids.len(), "Name each pane once.");
        let s = self
            .sessions
            .iter()
            .position(|s| s.id == session)
            .context("Session is gone.")?;
        ensure!(
            ids.iter()
                .all(|&id| self.locate(id).is_some_and(|at| at.0 == s)),
            "Use open panes from this session."
        );
        let session = &mut self.sessions[s];
        let target = match tab {
            Some(id) => {
                let tab = session
                    .tabs
                    .iter()
                    .find(|t| t.id == id)
                    .context("Tab has closed.")?;
                ensure!(
                    tab.tree.ids().iter().all(|id| named.contains(id)),
                    "Name every pane in the tab."
                );
                id
            }
            None => {
                let tab = Tab::new(ids[0]);
                let id = tab.id;
                session.tabs.push(tab);
                id
            }
        };
        session.tabs.retain_mut(|tab| {
            if tab.id == target {
                return true;
            }
            for &id in &ids {
                if tab.tree.contains(id) {
                    let Some(rest) = tab.tree.clone().without(id) else {
                        return false;
                    };
                    tab.tree = rest;
                }
            }
            if !tab.tree.contains(tab.focus) {
                tab.focus = tab.tree.ids()[0];
                tab.zoom = false;
            }
            tab.zoom &= matches!(tab.tree, Tree::Split { .. });
            true
        });
        let tab = session.tabs.iter_mut().find(|t| t.id == target).unwrap();
        tab.tree = tree;
        tab.zoom &= matches!(tab.tree, Tree::Split { .. });
        if !session.tabs.iter().any(|t| t.id == session.active) {
            session.active = target;
        }
        Ok(())
    }

    /// Name the tab that holds a pane.
    pub fn entitle(&mut self, id: Id, name: &str) -> Result<()> {
        let (s, t) = self.locate(id).context("Pane is no longer open.")?;
        self.sessions[s].tabs[t].name = tidy(name);
        Ok(())
    }

    fn remove(&mut self, id: Id, remember: bool) -> Result<()> {
        let (s, t) = self.locate(id).context("Pane is already closed.")?;
        let session = &mut self.sessions[s];
        let tab = &mut session.tabs[t];
        let rest = tab.tree.clone().without(id);
        if remember {
            self.closed.push(Closed {
                pane: id,
                session: session.id,
                name: session.name.clone(),
                root: session.root.clone(),
                slot: t,
                tab: tab.clone(),
                remainder: rest.clone(),
            });
        }
        if let Some(tree) = rest {
            tab.tree = tree;
            if tab.focus == id {
                tab.focus = *tab.tree.ids().last().unwrap();
            }
            tab.zoom = false;
        } else {
            let removed = session.tabs.remove(t);
            if session.tabs.is_empty() {
                let was_active = Some(session.id) == self.active;
                self.sessions.remove(s);
                if was_active {
                    self.active = self
                        .sessions
                        .get(s)
                        .or_else(|| self.sessions.last())
                        .map(|s| s.id);
                }
            } else if removed.id == session.active {
                session.active = session.tabs[t.min(session.tabs.len() - 1)].id;
            }
        }
        Ok(())
    }

    pub fn forget(&mut self, id: Id) -> Result<()> {
        if self.locate(id).is_some() {
            self.remove(id, false)?;
        } else {
            self.closed.retain(|c| c.pane != id);
        }
        self.panes.remove(&id).context("Pane is gone.")?;
        Ok(())
    }

    fn reopen(&mut self, id: Option<Id>) -> Result<()> {
        let index = self
            .closed
            .iter()
            .rposition(|c| id.is_none_or(|id| c.pane == id))
            .context("No closed pane to restore.")?;
        let old = self.closed.remove(index);
        let session = if let Some(i) = self.sessions.iter().position(|s| s.id == old.session) {
            &mut self.sessions[i]
        } else {
            self.sessions.push(Session {
                id: old.session,
                root: old.root,
                name: old.name,
                tabs: vec![],
                active: old.tab.id,
            });
            self.sessions.last_mut().unwrap()
        };
        self.active = Some(session.id);
        if let Some(tab) = session.tabs.iter_mut().find(|t| t.id == old.tab.id) {
            if Some(&tab.tree) == old.remainder.as_ref() {
                tab.tree = old.tab.tree;
                tab.focus = old.pane;
            } else {
                // A later edit owns the current shape. Insert without undoing it.
                tab.split(tab.focus, old.pane, Edge::Right, 0.5)?;
            }
            session.active = tab.id;
        } else {
            let mut tab = Tab::new(old.pane);
            tab.name = old.tab.name;
            tab.id = old.tab.id;
            session.insert(tab, old.slot);
        }
        Ok(())
    }

    pub fn edit(&mut self, edit: Edit, bounds: Rect) -> Result<()> {
        match edit {
            Edit::TextSize { delta } => {
                self.font_size = match delta {
                    0 => DEFAULT_FONT,
                    -1 | 1 => self
                        .font_size
                        .saturating_add_signed(delta)
                        .clamp(*FONT_RANGE.start(), *FONT_RANGE.end()),
                    _ => bail!("Choose a single text size step."),
                };
            }
            Edit::Session { id } => {
                ensure!(self.sessions.iter().any(|s| s.id == id), "Session is gone.");
                self.active = Some(id);
            }
            Edit::Reopen { id } => self.reopen(id)?,
            Edit::Agents { id, access } => {
                let pane = self.panes.get_mut(&id).context("Pane is gone.")?;
                ensure!(
                    pane.kind == Kind::Shell || access != Access::Run,
                    "Agents cannot write in a conversation."
                );
                pane.agents = access;
            }
            Edit::Pause { on } => self.paused = on,
            Edit::Focus { id } => self.focus(id)?,
            Edit::Close { id } => self.remove(id, true)?,
            Edit::Move { id, target, edge } => {
                ensure!(id != target, "Choose a different pane.");
                let a = self.locate(id).context("Source has moved.")?;
                let b = self.locate(target).context("Destination has moved.")?;
                ensure!(a.0 == b.0, "Move panes within the same session.");
                self.remove(id, false)?;
                self.focus(target)?;
                let (s, t) = self.selected()?;
                self.sessions[s].tabs[t].split(target, id, edge, 0.5)?;
            }
            other => self.edit_active(other, bounds)?,
        }
        Ok(())
    }

    fn edit_active(&mut self, edit: Edit, bounds: Rect) -> Result<()> {
        let (s, t) = self.selected()?;
        let session = &mut self.sessions[s];
        let count = session.tabs.len();
        let tab = &mut session.tabs[t];
        let focus = tab.focus;
        match edit {
            Edit::Tab { id } => {
                ensure!(session.tabs.iter().any(|t| t.id == id), "Tab has closed.");
                session.active = id;
            }
            Edit::Zoom => {
                if matches!(tab.tree, Tree::Split { .. }) {
                    tab.zoom = !tab.zoom;
                }
            }
            Edit::Rotate | Edit::Swap { target: None } => {
                if let Some(id) = tab.tree.divider(focus, None) {
                    tab.tree.flip(id, matches!(edit, Edit::Rotate));
                }
            }
            Edit::Swap { target: Some(id) } => {
                ensure!(tab.tree.contains(id), "Select a pane in this tab.");
                tab.tree.swap(focus, id);
            }
            Edit::Navigate { edge, resize } => {
                let map = tab.tree.arrange(bounds);
                if resize {
                    if let Some(id) = tab.tree.divider(focus, Some(edge.axis())) {
                        tab.tree
                            .set_ratio(id, map.dividers[&id].shift(edge.sign() * 28.));
                    }
                } else if let Some(id) = map.neighbor(focus, edge) {
                    tab.focus = id;
                }
            }
            Edit::Resize { id, ratio } => {
                ensure!(
                    ratio.is_finite() && tab.tree.set_ratio(id, ratio),
                    "Divider has moved."
                );
            }
            Edit::Cycle { delta, tabs } => {
                let next = |i: usize, n: usize| {
                    (i as i64 + i64::from(delta)).rem_euclid(n as i64) as usize
                };
                if tabs {
                    session.active = session.tabs[next(t, count)].id;
                } else {
                    let list = tab.tree.ids();
                    let at = list.iter().position(|&id| id == focus).unwrap();
                    tab.focus = list[next(at, list.len())];
                }
            }
            Edit::Lift => {
                if matches!(tab.tree, Tree::Pane { .. }) {
                    return Ok(());
                }
                self.remove(focus, false)?;
                self.sessions[s].insert(Tab::new(focus), t + 1);
            }
            Edit::Join { tab: destination } => {
                ensure!(count > 1, "Open a second tab first.");
                let prev = destination.unwrap_or(session.tabs[(t + count - 1) % count].id);
                let target = session
                    .tabs
                    .iter()
                    .enumerate()
                    .find(|(i, v)| *i != t && v.id == prev)
                    .context("Choose a different tab.")?
                    .1
                    .focus;
                self.edit(
                    Edit::Move {
                        id: focus,
                        target,
                        edge: Edge::Right,
                    },
                    bounds,
                )?;
            }
            Edit::Reorder { tab, index } => {
                let i = session
                    .tabs
                    .iter()
                    .position(|t| t.id == tab)
                    .context("Tab closed.")?;
                let item = session.tabs.remove(i);
                session.tabs.insert(index.min(count - 1), item);
            }
            Edit::Rename {
                name,
                session: project,
            } => {
                let name = tidy(&name);
                if project {
                    session.name = name.unwrap_or_else(|| label(&session.root));
                } else {
                    tab.name = name;
                }
            }
            _ => bail!("Unknown edit"),
        }
        Ok(())
    }
}

/// A nested repository or linked Git worktree is a checkout boundary.
/// Never add a shell's context to a draft in another checkout.
pub fn same_checkout(a: &Path, b: &Path) -> bool {
    fn checkout(path: &Path) -> &Path {
        path.ancestors()
            .find(|p| p.join(".git").exists())
            .unwrap_or(path)
    }
    a == b || checkout(a) == checkout(b)
}

//! Start a workspace from the guide. Creating a folder, opening an existing
//! folder and registering a project with T3 are three distinct user actions.
use super::{Incoming, Studio, emit};
use crate::setup;
use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::json;
use std::{
    env, fs, io,
    path::PathBuf,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use t3rex_core::{
    layout::Id,
    workspace::{Access, Book, Kind, MAX_DRAFT, Place},
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Agent {
    instance_id: String,
    model: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Project {
    folder: PathBuf,
    name: Option<String>,
    #[serde(default)]
    git: bool,
    shell: Option<Id>,
    agent: Option<Agent>,
    #[serde(default)]
    draft: String,
}

impl Project {
    fn prepare(&self) -> Result<PathBuf> {
        ensure!(self.folder.is_absolute(), "Enter a full folder path.");
        ensure!(
            self.draft.len() <= MAX_DRAFT,
            "Shorten the draft to 512 KiB."
        );
        ensure!(
            self.draft.is_empty() || self.agent.is_some(),
            "Choose an agent for this draft."
        );
        ensure!(
            self.shell.is_none() || (self.agent.is_some() && self.name.is_none()),
            "An agent can only join a shell in its existing folder."
        );
        if let Some(agent) = &self.agent {
            ensure!(
                [&agent.model, &agent.instance_id]
                    .iter()
                    .all(|v| !v.trim().is_empty() && v.len() <= 1024),
                "Choose an available model."
            );
        }
        let folder = self
            .folder
            .canonicalize()
            .context("Choose an existing folder you can access.")?;
        ensure!(folder.is_dir(), "Choose a directory, not a file.");
        let Some(name) = &self.name else {
            ensure!(!self.git, "Git setup is only available for a new folder.");
            return Ok(folder);
        };
        ensure!(
            !name.is_empty()
                && name.trim() == name
                && !matches!(name.as_str(), "." | "..")
                && !name.eq_ignore_ascii_case(".git")
                && !name.contains(['/', '\\'])
                && !name.chars().any(char::is_control),
            "Enter one folder name without slashes or leading or trailing spaces."
        );
        let git = if self.git {
            Some(setup::git().context("Install Git or uncheck Initialize Git.")?)
        } else {
            None
        };
        let path = folder.join(name);
        // An exclusive mkdir also refuses a file or a dangling symlink. Never
        // reuse, delete or initialize an existing directory, even on a retry.
        match fs::create_dir(&path) {
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                return Err(e).context(
                    "That name is taken. Choose another name or open the existing folder.",
                );
            }
            result => result.context("Couldn't create a folder here. Try a different location.")?,
        }
        if let Some(program) = git {
            init_git(program, &path).with_context(|| format!(
                "Created {}, but Git setup failed. Open it as an existing folder and run git init there.",
                path.display()
            ))?;
        }
        Ok(path)
    }

    fn open(self, book: &mut Book, path: PathBuf, place: Place) -> Result<Id> {
        // A guided start in an open session gets a fresh tab. Never replace
        // someone else's draft or assume the focused shell is still at root.
        let shell = if let Some(id) = self.shell {
            ensure!(
                book.locate(id).is_some()
                    && book
                        .panes
                        .get(&id)
                        .is_some_and(|pane| pane.kind == Kind::Shell
                            && pane.folder == path
                            && pane.agents != Access::Hidden
                            && pane.opener.is_none()),
                "The shell changed. Check its folder and try again."
            );
            id
        } else if let Some(session) = book.sessions.iter().find(|s| s.root == path) {
            book.insert(
                session.tab().focus,
                Kind::Shell,
                Place::Tab,
                path.clone(),
                "",
            )?
        } else {
            book.open(path.clone(), false)
        };
        let Some(agent) = self.agent else {
            return Ok(shell);
        };
        let id = book.insert(shell, Kind::Agent, place, path, &self.draft)?;
        book.panes.get_mut(&id).unwrap().preferences = Some(json!({
            "selection": { "instanceId": agent.instance_id, "model": agent.model },
            "runtime": "approval-required", "interaction": "default"
        }));
        Ok(id)
    }
}

fn init_git(program: PathBuf, path: &std::path::Path) -> Result<()> {
    let mut git = Command::new(program);
    // Do not let a caller's repository, index or template redirect this init.
    for (key, _) in env::vars_os() {
        if key.as_encoded_bytes().starts_with(b"GIT_") {
            git.env_remove(key);
        }
    }
    let mut child = git
        .args(["init", "--quiet", "--template="])
        .current_dir(path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(status) = child.try_wait()? {
            ensure!(status.success(), "Git init failed.");
            return Ok(());
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            bail!("Git did not respond.");
        }
        thread::sleep(Duration::from_millis(30));
    }
}

impl Studio<'_> {
    pub(super) fn check_setup(
        &mut self,
        ticket: Id,
        check: setup::Check,
        pane: Option<Id>,
    ) -> Result<()> {
        if self.checking {
            return emit(
                json!({"op":"setup","ticket":ticket,"message":"A check is still running. Try again shortly."}),
            );
        }
        let folder = pane.and_then(|id| self.folder(id).ok());
        self.checking = true;
        let tx = self.tx.clone();
        thread::spawn(move || {
            let report = setup::report(check, folder.as_deref());
            let _ = tx.send(Incoming::Job(Box::new(move |s| {
                s.checking = false;
                let _ = emit(json!({"op":"setup","ticket":ticket,"report":report}));
            })));
        });
        Ok(())
    }

    pub(super) fn start_project(&mut self, ticket: Id, project: Project) -> Result<()> {
        if self.creating {
            return emit(
                json!({"op":"project","ticket":ticket,"message":"A project is already opening."}),
            );
        }
        self.creating = true;
        let tx = self.tx.clone();
        thread::spawn(move || {
            let prepared = project.prepare();
            let _ = tx.send(Incoming::Job(Box::new(move |s| {
                s.creating = false;
                let result = prepared.and_then(|path| {
                    if let Some(shell) = project.shell {
                        ensure!(
                            s.folder(shell)? == path,
                            "The shell changed folders. Check the location again."
                        );
                    }
                    let mut next = s.book.clone();
                    let place = if s.bounds.w >= 780. {
                        Place::Split
                    } else if s.bounds.h >= 590. {
                        Place::Below
                    } else {
                        Place::Tab
                    };
                    let id = project.open(&mut next, path.clone(), place)?;
                    s.save(next).with_context(|| {
                        format!(
                            "Could not save the workspace. The folder {} still exists.",
                            path.display()
                        )
                    })?;
                    s.changed(true)?;
                    Ok(id)
                });
                let _ = reply(ticket, result);
            })));
        });
        Ok(())
    }

    pub(super) fn private_shell(&mut self, ticket: Id) -> Result<()> {
        let mut open = || {
            let home = PathBuf::from(env::var_os("HOME").context("Missing home directory.")?)
                .canonicalize()?;
            let mut next = self.book.clone();
            let id = next.open(home, true);
            next.panes.get_mut(&id).unwrap().agents = Access::Hidden;
            next.sessions.last_mut().unwrap().name = "Setup".to_string();
            self.save(next)?;
            self.changed(true)?;
            Ok(id)
        };
        reply(ticket, open())
    }
}

fn reply(ticket: Id, result: Result<Id>) -> Result<()> {
    match result {
        Ok(id) => emit(json!({"op":"project","ticket":ticket,"id":id})),
        Err(error) => {
            let exists = error
                .downcast_ref::<io::Error>()
                .is_some_and(|e| e.kind() == io::ErrorKind::AlreadyExists);
            emit(
                json!({"op":"project","ticket":ticket,"message":error.to_string(), "exists":exists}),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::unix::fs::symlink, path::Path};
    use tempfile::tempdir;

    fn new_project(parent: &Path, name: &str) -> Project {
        serde_json::from_value(json!({"folder":parent,"name":name,"git":true})).unwrap()
    }

    #[test]
    fn creates_only_a_fresh_child_and_never_reinitializes_existing_work() {
        let temp = tempdir().unwrap();
        let parent = temp.path().canonicalize().unwrap();
        let project = new_project(&parent, "Hello world 🌱");
        let path = project.prepare().unwrap();
        assert_eq!(path, parent.join("Hello world 🌱"));
        assert!(path.join(".git/HEAD").is_file());
        fs::write(path.join("keep"), "safe").unwrap();
        assert!(project.prepare().is_err());
        assert_eq!(fs::read(path.join("keep")).unwrap(), b"safe");
        let existing = parent.join("old");
        fs::create_dir(&existing).unwrap();
        symlink(&existing, parent.join("alias")).unwrap();
        symlink(parent.join("absent"), parent.join("dangling")).unwrap();
        for name in ["old", "alias", "dangling", "Hello world 🌱"] {
            assert!(new_project(&parent, name).prepare().is_err());
        }
        let mut open = new_project(&parent, "old");
        open.folder = parent.join("alias");
        open.name = None;
        assert!(open.prepare().is_err());
        open.git = false;
        assert_eq!(open.prepare().unwrap(), existing);
        assert!(!existing.join(".git").exists());
    }

    #[test]
    fn rejects_invalid_input_before_creating_a_folder() {
        let temp = tempdir().unwrap();
        let parent = temp.path();
        for name in [
            "",
            ".",
            "..",
            ".GIT",
            " hello",
            "x ",
            "a/b",
            "../escape",
            "a\\b",
            "a\nb",
        ] {
            assert!(new_project(parent, name).prepare().is_err());
        }
        let mut project = new_project(parent, "valid");
        project.draft = "needs an agent".into();
        assert!(project.prepare().is_err());
        project.agent = Some(Agent {
            instance_id: "local".into(),
            model: "example".into(),
        });
        project.draft = "x".repeat(MAX_DRAFT + 1);
        assert!(project.prepare().is_err());
        assert_eq!(fs::read_dir(parent).unwrap().count(), 0);
    }

    #[test]
    fn existing_session_keeps_its_draft_and_gets_a_new_pair_with_approval() {
        let temp = tempdir().unwrap();
        let path = temp.path().canonicalize().unwrap();
        let mut book = Book::default();
        let project: Project = serde_json::from_value(json!({
            "folder":path, "draft":"review before sending", "agent":{"instanceId":"local","model":"example"}
        })).unwrap();
        let shell = book.open(project.prepare().unwrap(), false);
        let original = book
            .insert(shell, Kind::Agent, Place::Split, path.clone(), "earlier")
            .unwrap();
        let id = project.open(&mut book, path.clone(), Place::Below).unwrap();
        assert_eq!(book.sessions.len(), 1);
        assert_eq!(book.sessions[0].tabs.len(), 2);
        assert_eq!(book.panes[&original].draft, "earlier");
        assert_eq!(book.sessions[0].tab().focus, id);
        assert_eq!(book.sessions[0].tab().tree.ids().len(), 2);
        let pane = &book.panes[&id];
        assert_eq!(pane.folder, path);
        assert_eq!(pane.draft, "review before sending");
        assert_eq!(pane.thread, None);
        let prefs = pane.preferences.as_ref().unwrap();
        assert_eq!(prefs["runtime"], "approval-required");
        assert_eq!(prefs["selection"]["model"], "example");
    }

    #[test]
    fn an_agent_can_join_the_same_visible_shell_only() {
        let temp = tempdir().unwrap();
        let path = temp.path().canonicalize().unwrap();
        let mut book = Book::default();
        let shell = book.open(path.clone(), false);
        let join = || -> Project {
            serde_json::from_value(json!({
                "folder":path, "shell":shell, "agent":{"instanceId":"local","model":"example"}
            }))
            .unwrap()
        };
        assert!(
            join()
                .open(&mut book, path.join("elsewhere"), Place::Split)
                .is_err()
        );
        book.panes.get_mut(&shell).unwrap().agents = Access::Hidden;
        assert!(join().open(&mut book, path.clone(), Place::Split).is_err());
        book.panes.get_mut(&shell).unwrap().agents = Access::default();
        let id = join().open(&mut book, path.clone(), Place::Split).unwrap();
        assert_eq!(book.panes.len(), 2);
        assert_eq!(book.sessions[0].tab().tree.ids(), vec![shell, id]);
    }
}

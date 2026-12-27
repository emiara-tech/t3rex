//! One SSH channel carries the same desktop protocol as a local workspace.
//! Never interpolate a folder, draft or session id into a remote shell command.
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::{
    env,
    io::{self, BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::Duration,
};

const HELLO: &str = concat!("T3Rex/1 ", env!("CARGO_PKG_VERSION"));
const COMMAND: &str = "exec t3rex-core remote-v1";
const MAX_GREETING: usize = 16384;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Peer {
    pub name: String,
    pub platform: String,
    pub folder: Option<PathBuf>,
}

impl Peer {
    fn validate(&self) -> Result<()> {
        // The destination is a host or a trusted OpenSSH alias. Connect options,
        // ports and identity files belong in SSH configuration.
        ensure!(
            !self.name.is_empty()
                && self.name.len() <= 128
                && self.name.split('@').count() <= 2
                && self.name.split('@').all(|part| {
                    !part.is_empty()
                        && !part.starts_with('-')
                        && part
                            .bytes()
                            .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
                }),
            "Choose an SSH host alias or user@host. Put the port and other options in SSH config."
        );
        ensure!(
            matches!(self.platform.as_str(), "macos" | "linux"),
            "Unknown desktop platform."
        );
        if let Some(path) = &self.folder {
            ensure!(path.is_absolute(), "Use an absolute remote project folder.");
        }
        Ok(())
    }
}

// The receiving service uses its own HOME, PATH, T3 settings and workspace.
// Startup order prevents a mismatched or missing helper receiving the folder.
pub fn serve() -> Result<()> {
    println!("{HELLO}");
    io::stdout().flush()?;
    let mut bytes = Vec::new();
    io::stdin()
        .lock()
        .take(MAX_GREETING as u64)
        .read_until(b'\n', &mut bytes)?;
    ensure!(
        bytes.last() == Some(&b'\n'),
        "Missing remote workspace greeting."
    );
    let peer: Peer = serde_json::from_slice(&bytes)?;
    peer.validate()?;
    crate::studio::run(peer.folder.as_deref(), Some(&peer))
}

fn ssh(peer: &Peer) -> Result<Command> {
    peer.validate()?;
    let mut ssh = Command::new("/usr/bin/ssh");
    // Even a wide SendEnv rule must not copy the launcher's project,
    // server overrides or terminal integration token to the other machine.
    for (name, _) in env::vars_os() {
        if name.to_str().is_some_and(|key| {
            key.starts_with("T3REX_") || key.starts_with("T3CODE_") || key == "OSC7577_TOKEN"
        }) {
            ssh.env_remove(name);
        }
    }
    if let Some(config) = env::var_os("T3REX_SSH_CONFIG").map(PathBuf::from) {
        ensure!(
            config.is_absolute() && config.is_file(),
            "Use an absolute SSH config file."
        );
        ssh.arg("-F").arg(config);
    }
    ssh.arg("-T");
    for setting in [
        "BatchMode=yes",
        "StrictHostKeyChecking=yes",
        "ForwardAgent=no",
        "ForwardX11=no",
        "ClearAllForwardings=yes",
        "PermitLocalCommand=no",
        "ControlMaster=no",
        "ControlPath=none",
        "ConnectTimeout=10",
        "ServerAliveInterval=10",
        "ServerAliveCountMax=3",
    ] {
        ssh.arg("-o").arg(setting);
    }
    ssh.arg("--").arg(&peer.name).arg(COMMAND);
    Ok(ssh)
}

// Linux can specialize io::copy to splice on the desktop's socket/pipe pair.
// An interactive write must reach the reader before another input or EOF.
fn relay(mut source: impl Read, mut destination: impl Write) -> io::Result<()> {
    let mut buffer = [0; 32 * 1024];
    loop {
        match source.read(&mut buffer) {
            Ok(0) => return Ok(()),
            Ok(n) => {
                destination.write_all(&buffer[..n])?;
                destination.flush()?;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
}

pub fn connect(name: String, folder: Option<PathBuf>) -> Result<()> {
    let peer = Peer {
        name,
        folder,
        platform: env::consts::OS.to_owned(),
    };
    let mut ssh = ssh(&peer)?;
    let mut greeting = serde_json::to_vec(&peer)?;
    greeting.push(b'\n');
    ensure!(
        greeting.len() <= MAX_GREETING,
        "The remote workspace path is too long."
    );
    let mut child = ssh
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("Install the OpenSSH client to open a remote workspace.")?;
    let result = (|| {
        let mut input = child.stdin.take().context("No SSH input.")?;
        let mut output = BufReader::new(child.stdout.take().context("No SSH output.")?);
        let (tx, rx) = mpsc::sync_channel(1);
        thread::spawn(move || {
            let mut line = String::new();
            if output.by_ref().take(256).read_line(&mut line).is_ok()
                && line == format!("{HELLO}\n")
            {
                let _ = tx.send(output);
            }
        });
        let Ok(reader) = rx.recv_timeout(Duration::from_secs(18)) else {
            bail!(
                "Could not open {}. Check noninteractive SSH, the host key and the matching t3rex-core on its PATH.",
                peer.name
            );
        };
        input.write_all(&greeting)?;
        input.flush()?;
        thread::spawn(move || {
            // EOF closes the SSH channel and releases the remote writer lock.
            let _ = relay(io::stdin().lock(), input);
        });
        relay(reader, io::stdout().lock())?;
        Ok(())
    })();
    if result.is_err() {
        let _ = child.kill();
    }
    let _ = child.wait();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_validated_destination_and_fixed_command_enter_ssh_arguments() {
        for name in [
            "",
            "-F",
            "a b",
            "u@",
            "-oProxyCommand=x",
            "u@-V",
            "u@a@b",
            "a;pwd",
            "host\ntail",
        ] {
            assert!(
                Peer {
                    name: name.into(),
                    platform: "linux".into(),
                    folder: None
                }
                .validate()
                .is_err()
            );
        }
        let mut peer = Peer {
            name: "user@build-host".into(),
            platform: "macos".into(),
            folder: Some(PathBuf::from("/work/a b '$(echo)'")),
        };
        let args = ssh(&peer)
            .unwrap()
            .get_args()
            .map(|a| a.to_string_lossy().into_owned())
            .collect::<Vec<_>>();
        assert!(args.ends_with(&["--".into(), peer.name.clone(), COMMAND.into()]));
        assert!(!args.iter().any(|s| s.contains("/work/")));
        assert!(args.contains(&"ForwardAgent=no".into()));
        assert!(args.contains(&"ClearAllForwardings=yes".into()));
        assert!(args.contains(&"StrictHostKeyChecking=yes".into()));
        peer.folder = Some("relative".into());
        assert!(peer.validate().is_err());
    }
}

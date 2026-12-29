mod control;
mod mcp;
mod media;
mod remote;
mod setup;
mod studio;
use anyhow::{Context, Result, bail};
use std::{env, path::Path};
use t3rex_core::{pty, store};

fn run() -> Result<()> {
    let mut args = env::args();
    let first = args.next().unwrap_or_default();
    if Path::new(&first)
        .file_name()
        .is_some_and(|name| name == "agent")
    {
        return store::agent(args);
    }
    match args.next().as_deref() {
        // Exact consumes its own host arguments before starting the application.
        // Both hosts support opening a project via the launch environment.
        Some(mode @ ("studio" | "reattach")) => {
            // T3REX_OPEN is a launch request. Reconnecting must restore the
            // current session, even after the user switched projects.
            let folder = if mode == "studio" {
                args.next()
                    .map(Into::into)
                    .or_else(|| env::var_os("T3REX_OPEN"))
            } else {
                None
            };
            match env::var("T3REX_SSH") {
                Ok(host) => {
                    remote::connect(host, folder.map(Into::into)).inspect_err(studio::fatal)
                }
                Err(env::VarError::NotPresent) => {
                    studio::run(folder.as_deref().map(Path::new), None)
                }
                Err(_) => bail!("Invalid SSH host."),
            }
        }
        Some("remote-v1") => remote::serve(),
        Some("agent") => store::agent(args),
        Some("mcp") => mcp::serve(),
        Some("doctor") => setup::doctor(args),
        Some("connect") => mcp::connect(true),
        Some("disconnect") => mcp::connect(false),
        Some("-h" | "--help" | "help") => {
            println!("{}", mcp::help(Path::new(&first)));
            Ok(())
        }
        Some("broker") => {
            let id = args.next().context("Pane required.")?.parse()?;
            let cols = args.next().context("Columns required.")?.parse()?;
            let rows = args.next().context("Rows required.")?.parse()?;
            pty::serve(id, pty::Size { cols, rows })
        }
        _ => bail!("Use t3rex --help or agent --help from a T3Rex shell."),
    }
}

fn main() {
    if let Err(error) = run() {
        eprintln!("T3Rex: {error:#}");
        std::process::exit(1);
    }
}

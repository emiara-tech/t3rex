use super::{layout::*, workspace::*};
use anyhow::Context;
use std::{collections::BTreeSet, fs, path::Path};

fn size() -> Rect {
    Rect::window(1397., 901.)
}

fn edit(book: &mut Book, e: Edit) {
    book.edit(e, size()).unwrap();
    book.validate().unwrap();
}

#[test]
fn text_size_is_bounded_and_preserves_the_active_layout() {
    let (mut b, ..) = sample();
    let before = b.clone();
    let mut legacy = serde_json::to_value(&b).unwrap();
    legacy.as_object_mut().unwrap().remove("font_size");
    assert_eq!(serde_json::from_value::<Book>(legacy).unwrap(), b);
    for _ in 0..30 {
        edit(&mut b, Edit::TextSize { delta: 1 });
    }
    assert_eq!(b.font_size, 24);
    let saved = serde_json::to_vec(&b).unwrap();
    b = serde_json::from_slice(&saved).unwrap();
    assert_eq!(b.font_size, 24);
    for _ in 0..30 {
        edit(&mut b, Edit::TextSize { delta: -1 });
    }
    assert_eq!(b.font_size, 11);
    assert!(b.edit(Edit::TextSize { delta: 5 }, size()).is_err());
    edit(&mut b, Edit::TextSize { delta: 0 });
    assert_eq!(b, before);
}

fn sample() -> (Book, Id, Id, Id) {
    let mut b = Book::default();
    let a = b.open("/tmp".into(), false);
    let agent = b
        .insert(a, Kind::Agent, Place::Split, "/tmp".into(), "unsubmitted")
        .unwrap();
    let below = b
        .insert(a, Kind::Shell, Place::Below, "/tmp".into(), "")
        .unwrap();
    b.panes.get_mut(&agent).unwrap().thread = Some("abc".into());
    b.validate().unwrap();
    (b, a, agent, below)
}

#[test]
fn navigation_zoom_resize_and_flip_are_reversible() {
    let (mut book, a, b, c) = sample();
    let g = book.tab().unwrap().geometry(size());
    assert_eq!(g.neighbor(a, Edge::Down), Some(c));
    assert_eq!(g.neighbor(c, Edge::Right), Some(b));
    assert_eq!(g.neighbor(b, Edge::Up), None);
    edit(
        &mut book,
        Edit::Navigate {
            edge: Edge::Right,
            resize: false,
        },
    );
    assert_eq!(book.current(), Some(b));
    edit(&mut book, Edit::Zoom);
    assert_eq!(book.tab().unwrap().geometry(size()).panes[&b], size());
    edit(&mut book, Edit::Zoom);
    assert_eq!(book.tab().unwrap().geometry(size()), g);
    edit(
        &mut book,
        Edit::Navigate {
            edge: Edge::Left,
            resize: true,
        },
    );
    let smaller = book.tab().unwrap().geometry(size());
    assert_eq!(smaller.panes[&a].w, g.panes[&a].w - 28.);
    edit(&mut book, Edit::Swap { target: None });
    assert_eq!(
        book.tab().unwrap().geometry(size()).neighbor(a, Edge::Left),
        Some(b)
    );
    assert_eq!(book.current(), Some(b));
    edit(&mut book, Edit::Rotate);
    assert_eq!(book.tab().unwrap().geometry(size()).panes[&b].w, size().w);
}

#[test]
fn lifting_moving_and_joining_never_clone_or_drop_a_pane() {
    let (mut book, a, b, c) = sample();
    let before = book.panes.clone();
    book.focus(b).unwrap();
    edit(&mut book, Edit::Lift);
    assert_eq!(book.session().unwrap().tabs.len(), 2);
    assert_eq!(book.tab().unwrap().tree.ids(), vec![b]);
    edit(&mut book, Edit::Join { tab: None });
    assert_eq!(book.session().unwrap().tabs.len(), 1);
    edit(
        &mut book,
        Edit::Move {
            id: a,
            target: b,
            edge: Edge::Down,
        },
    );
    assert_eq!(book.tab().unwrap().tree.ids(), vec![c, b, a]);
    edit(&mut book, Edit::Swap { target: Some(c) });
    assert_eq!(book.tab().unwrap().tree.ids(), vec![a, b, c]);
    assert_eq!(before, book.panes);
    assert_eq!(book.resume(a, "abc".into()).unwrap(), b);
    assert_eq!(book.current(), Some(b));
}

#[test]
fn reopen_uses_the_original_split_but_never_reverts_intervening_work() {
    let (mut book, a, b, c) = sample();
    let tree = book.tab().unwrap().tree.clone();
    edit(&mut book, Edit::Close { id: b });
    assert_eq!(book.tab().unwrap().tree.ids(), vec![a, c]);
    edit(
        &mut book,
        Edit::Rename {
            name: "Keep this title".into(),
            session: false,
        },
    );
    edit(&mut book, Edit::Zoom);
    edit(&mut book, Edit::Reopen { id: None });
    assert!(book.tab().unwrap().zoom);
    assert_eq!(book.tab().unwrap().name.as_deref(), Some("Keep this title"));
    assert_eq!(tree, book.tab().unwrap().tree);
    edit(&mut book, Edit::Close { id: b });
    let new = book
        .insert(a, Kind::Shell, Place::Split, "/tmp".into(), "")
        .unwrap();
    edit(&mut book, Edit::Reopen { id: Some(b) });
    assert!(book.tab().unwrap().tree.contains(new));
    assert_eq!(book.panes[&b].draft, "unsubmitted");
    for id in [a, b, c, new] {
        edit(&mut book, Edit::Close { id });
    }
    assert!(book.active.is_none());
    let mut restored: Book = serde_json::from_slice(&serde_json::to_vec(&book).unwrap()).unwrap();
    for _ in 0..4 {
        edit(&mut restored, Edit::Reopen { id: None });
    }
    assert_eq!(restored.tab().unwrap().tree.ids().len(), 4);
    assert_eq!(restored.panes[&b].thread.as_deref(), Some("abc"));
}

#[test]
fn here_requires_one_matching_checkout() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path();
    fs::create_dir(path.join(".git")).unwrap();
    fs::create_dir(path.join("sub")).unwrap();
    fs::create_dir(path.join("nested")).unwrap();
    fs::write(path.join("nested/.git"), "gitdir: somewhere").unwrap();
    let mut book = Book::default();
    let shell = book.open(path.into(), false);
    let first = book
        .insert(shell, Kind::Agent, Place::Here, path.into(), "one")
        .unwrap();
    assert_eq!(
        book.insert(shell, Kind::Agent, Place::Here, path.join("sub"), "two")
            .unwrap(),
        first
    );
    assert_eq!(book.panes[&first].draft, "one\n\ntwo");
    let nested = book
        .insert(
            shell,
            Kind::Agent,
            Place::Here,
            path.join("nested"),
            "other",
        )
        .unwrap();
    assert_ne!(first, nested);
    let third = book
        .insert(shell, Kind::Agent, Place::Here, path.into(), "ambiguous")
        .unwrap();
    assert_ne!(first, third);
    assert_ne!(nested, third);
    assert!(!same_checkout(path, Path::new("/unrelated")));
}

#[test]
fn sessions_and_tabs_keep_their_active_ids_on_reorder_and_rename() {
    let (mut book, a, b, _) = sample();
    let session = book.active.unwrap();
    let tab = book.tab().unwrap().id;
    let next = book
        .insert(a, Kind::Agent, Place::Tab, "/tmp".into(), "Next")
        .unwrap();
    edit(&mut book, Edit::Reorder { tab, index: 1 });
    assert_eq!(book.current(), Some(next));
    edit(
        &mut book,
        Edit::Cycle {
            tabs: true,
            delta: -1,
        },
    );
    assert_eq!(book.tab().unwrap().id, tab);
    edit(
        &mut book,
        Edit::Rename {
            name: "  Changes ".into(),
            session: false,
        },
    );
    book.open("/tmp".into(), true);
    assert_ne!(book.active.unwrap(), session);
    assert!(
        book.edit(
            Edit::Move {
                id: b,
                target: book.current().unwrap(),
                edge: Edge::Up
            },
            size()
        )
        .is_err()
    );
    edit(&mut book, Edit::Session { id: session });
    assert_eq!(book.tab().unwrap().name.as_deref(), Some("Changes"));
    book.validate().unwrap();
}

#[test]
fn a_layout_reads_back_the_way_it_is_written() {
    let ids: Vec<_> = (0..5).map(|_| Id::new_v4()).collect();
    let name = |id| "abcde"[ids.iter().position(|&i| i == id).unwrap()..][..1].to_owned();
    let read = |text: &str| {
        let find = |name: &str| "abcde".find(name).map(|i| ids[i]).context("Unknown pane.");
        Tree::from_sketch(text, &find).map(|tree| tree.sketch(&name))
    };
    for text in [
        "a",
        "a | b",
        "a / b / c",
        "a 60% | (b / c) 40%",
        "a 20% / b 50% / c 30%",
        "(a | b) / (c | (d / e))",
    ] {
        assert_eq!(read(text).unwrap(), text);
    }
    for (short, full) in [
        ("((a|b))", "a | b"),
        ("a/b|c", "(a / b) | c"),
        ("a 60% | b", "a 60% | b 40%"),
        ("a | (b | c)", "a 50% | b 25% | c 25%"),
        ("a 90% | b 90%", "a | b"),
    ] {
        assert_eq!(read(short).unwrap(), full);
    }
    let deep = "(".repeat(30) + "a" + &")".repeat(30);
    for wrong in [
        "",
        "x",
        "a b",
        "a |",
        "| a",
        "(a | b",
        "a | b)",
        "a 0% | b",
        "a 60% | b 50% | c",
        &deep,
    ] {
        assert!(read(wrong).is_err(), "{wrong}");
    }
}

#[test]
fn a_layout_changes_around_the_person() {
    let (mut book, a, agent, below) = sample();
    edit(&mut book, Edit::Focus { id: a });
    edit(&mut book, Edit::Zoom);
    let (session, tab) = (book.active.unwrap(), book.tab().unwrap().id);
    let add = |book: &mut Book, place| {
        let new = |book: &mut Book| book.insert(agent, Kind::Shell, place, "/tmp".into(), "");
        let id = book.aside(new).unwrap();
        book.validate().unwrap();
        assert_eq!((book.tab().unwrap().id, book.current()), (tab, Some(a)));
        assert!(book.tab().unwrap().zoom);
        id
    };
    let (beside, apart) = (add(&mut book, Place::Split), add(&mut book, Place::Tab));
    let pair = |first, second| {
        let mut tree = Tree::leaf(first);
        tree.split(first, second, Edge::Right, 0.5).unwrap();
        tree
    };
    let reshape = |book: &mut Book, tab, tree| {
        book.aside(|book| book.reshape(session, tab, tree))?;
        book.validate()
    };
    // Leaving out a pane of the tab, or naming one twice, changes nothing.
    for tree in [pair(a, agent), pair(a, a)] {
        assert!(reshape(&mut book.clone(), Some(tab), tree).is_err());
    }
    // The last pane of a tab takes the tab along. The others keep what they had.
    reshape(&mut book, None, pair(apart, beside)).unwrap();
    let ids = |book: &Book| -> Vec<_> {
        let tabs = &book.session().unwrap().tabs;
        tabs.iter().map(|tab| tab.tree.ids()).collect()
    };
    assert_eq!(ids(&book), [vec![a, below, agent], vec![apart, beside]]);
    assert_eq!(book.current(), Some(a));
    // The person goes where their pane goes, and the keyboard stays in it.
    reshape(&mut book, None, pair(agent, a)).unwrap();
    assert_eq!(
        ids(&book),
        [vec![below], vec![apart, beside], vec![agent, a]]
    );
    assert_eq!(book.current(), Some(a));
    let elsewhere = book.open("/".into(), false);
    reshape(&mut book, None, Tree::leaf(a)).unwrap();
    assert_eq!(book.current(), Some(elsewhere));
}

#[test]
fn what_agents_may_do_is_kept_and_earlier_workspaces_still_open() {
    let (mut book, a, agent, _) = sample();
    let mut old = serde_json::to_value(&book).unwrap();
    old.as_object_mut().unwrap().remove("paused");
    for pane in old["panes"].as_object_mut().unwrap().values_mut() {
        let pane = pane.as_object_mut().unwrap();
        assert!(pane.remove("agents").is_some() && pane.remove("opener").is_some());
    }
    assert_eq!(serde_json::from_value::<Book>(old).unwrap(), book);
    let access = Access::Run;
    assert!(
        book.edit(Edit::Agents { id: agent, access }, size())
            .is_err()
    );
    edit(&mut book, Edit::Agents { id: a, access });
    let access = Access::Hidden;
    edit(&mut book, Edit::Agents { id: agent, access });
    edit(&mut book, Edit::Pause { on: true });
    let saved = serde_json::to_vec(&book).unwrap();
    assert_eq!(serde_json::from_slice::<Book>(&saved).unwrap(), book);
}

#[test]
fn malformed_state_is_refused() {
    let (mut book, _, agent, _) = sample();
    book.sessions[0].tabs[0].focus = Id::new_v4();
    assert!(book.validate().is_err());
    book.sessions[0].tabs[0].focus = agent;
    let id = book.tab().unwrap().tree.ids()[0];
    book.sessions[0].tabs[0]
        .tree
        .split(agent, id, Edge::Right, 0.5)
        .unwrap();
    assert!(book.validate().is_err());
}

#[test]
fn long_edit_sequences_conserve_panes_and_cover_every_pixel() {
    let (mut book, _, _, _) = sample();
    let mut seed = 2169_u32;
    for round in 0..600 {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let Some(id) = book.current() else {
            edit(&mut book, Edit::Reopen { id: None });
            continue;
        };
        let target = *book.tab().unwrap().tree.ids().first().unwrap();
        let edge = [Edge::Right, Edge::Left, Edge::Up, Edge::Down][seed as usize % 4];
        match seed % 13 {
            0..=2 if book.panes.len() < 24 => {
                let place = if seed & 1 == 0 {
                    Place::Below
                } else {
                    Place::Split
                };
                book.insert(id, Kind::Agent, place, "/tmp".into(), "")
                    .unwrap();
            }
            3 => edit(&mut book, Edit::Lift),
            4 if book.session().unwrap().tabs.len() > 1 => {
                edit(&mut book, Edit::Join { tab: None })
            }
            5 if id != target => edit(&mut book, Edit::Move { id, target, edge }),
            6 => edit(&mut book, Edit::Close { id }),
            7 if !book.closed.is_empty() => edit(&mut book, Edit::Reopen { id: None }),
            8 => edit(&mut book, Edit::Rotate),
            9 => edit(&mut book, Edit::Swap { target: None }),
            _ => edit(
                &mut book,
                Edit::Navigate {
                    edge,
                    resize: seed.is_multiple_of(2),
                },
            ),
        }
        book.validate().unwrap();
        let all: BTreeSet<_> = book
            .sessions
            .iter()
            .flat_map(|s| &s.tabs)
            .flat_map(|t| t.tree.ids())
            .chain(book.closed.iter().map(|c| c.pane))
            .collect();
        assert_eq!(all.len(), book.panes.len());
        if let Some(tab) = book.tab() {
            let text = tab.tree.sketch(&|id| id.to_string());
            let read = Tree::from_sketch(&text, &|name| Ok(name.parse()?)).unwrap();
            assert_eq!(read.ids(), tab.tree.ids(), "{text}");
            for win in [size(), Rect::window(702., 360.), Rect::window(10., 9.)] {
                let g = tab.geometry(win);
                let area: f64 = g
                    .panes
                    .values()
                    .chain(g.dividers.values().map(|d| &d.rect))
                    .map(|r| {
                        assert!(r.w >= 0. && r.h >= 0.);
                        r.w * r.h
                    })
                    .sum();
                assert!((area - win.w * win.h).abs() < 0.001, "step {round}");
            }
        }
    }
}

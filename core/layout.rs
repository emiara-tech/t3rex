//! Pane identity is independent of placement. A leaf is just a stable key.
use anyhow::{Result, bail, ensure};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use uuid::Uuid;

pub type Id = Uuid;
pub const GUTTER: f64 = 6.0;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Axis {
    X,
    Y,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Edge {
    Left,
    Right,
    Up,
    Down,
}

impl Edge {
    pub fn axis(self) -> Axis {
        match self {
            Self::Left | Self::Right => Axis::X,
            _ => Axis::Y,
        }
    }

    pub fn before(self) -> bool {
        matches!(self, Self::Left | Self::Up)
    }

    pub fn sign(self) -> f64 {
        if self.before() { -1. } else { 1. }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Tree {
    Pane {
        id: Id,
    },
    Split {
        id: Id,
        axis: Axis,
        ratio: f64,
        first: Box<Tree>,
        second: Box<Tree>,
    },
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Serialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn window(width: f64, height: f64) -> Self {
        Self {
            x: 0.,
            y: 0.,
            w: width.clamp(1., 65536.),
            h: height.clamp(1., 65536.),
        }
    }

    fn span(self, axis: Axis) -> (f64, f64) {
        if axis == Axis::X {
            (self.x, self.w)
        } else {
            (self.y, self.h)
        }
    }

    fn clipped(self, axis: Axis, start: f64, len: f64) -> Self {
        match axis {
            Axis::X => Self {
                x: start,
                w: len,
                ..self
            },
            Axis::Y => Self {
                y: start,
                h: len,
                ..self
            },
        }
    }
}

#[derive(Clone, Copy, Debug, Serialize, PartialEq)]
pub struct Divider {
    pub axis: Axis,
    pub bounds: Rect,
    pub rect: Rect,
    pub min: f64,
    pub max: f64,
}

impl Divider {
    pub fn shift(self, delta: f64) -> f64 {
        let (start, extent) = self.bounds.span(self.axis);
        let (position, gap) = self.rect.span(self.axis);
        ((position - start + delta) / (extent - gap).max(1.)).clamp(self.min, self.max)
    }
}

#[derive(Clone, Debug, Default, Serialize, PartialEq)]
pub struct Geometry {
    pub panes: BTreeMap<Id, Rect>,
    pub dividers: BTreeMap<Id, Divider>,
}

impl Geometry {
    pub fn neighbor(&self, id: Id, edge: Edge) -> Option<Id> {
        let primary = edge.axis();
        let other = if primary == Axis::X { Axis::Y } else { Axis::X };
        let current = self.panes.get(&id)?;
        let (start, size) = current.span(primary);
        let (near, width) = current.span(other);
        self.panes
            .iter()
            .filter_map(|(&key, rect)| {
                let (x, w) = rect.span(primary);
                let (y, h) = rect.span(other);
                let gap = if edge.before() {
                    start - (x + w)
                } else {
                    x - (start + size)
                };
                let overlap = (near + width).min(y + h) - near.max(y);
                if key == id || gap < -0.01 || overlap <= 0. {
                    return None;
                }
                // A tie goes to the upper or left pane, independent of UUID ordering.
                let offset = (near + width / 2. - y - h / 2.).abs();
                Some((key, (gap, offset, y)))
            })
            .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap())
            .map(|(key, _)| key)
    }
}

impl Tree {
    pub fn leaf(id: Id) -> Self {
        Self::Pane { id }
    }

    pub fn ids(&self) -> Vec<Id> {
        let mut ids = vec![];
        self.visit(&mut |id| ids.push(id));
        ids
    }

    fn visit(&self, f: &mut impl FnMut(Id)) {
        match self {
            Self::Pane { id } => f(*id),
            Self::Split { first, second, .. } => {
                first.visit(f);
                second.visit(f);
            }
        }
    }

    pub fn contains(&self, needle: Id) -> bool {
        match self {
            Self::Pane { id } => needle == *id,
            Self::Split { first, second, .. } => first.contains(needle) || second.contains(needle),
        }
    }

    pub fn validate(&self, seen: &mut HashSet<Id>, depth: usize) -> Result<()> {
        ensure!(
            depth <= 48,
            "Split tree is too deep. Lift a pane into a new tab."
        );
        match self {
            Self::Pane { id } => ensure!(seen.insert(*id), "Duplicate pane"),
            Self::Split {
                id,
                axis: _,
                ratio,
                first,
                second,
            } => {
                ensure!(seen.insert(*id), "Duplicate divider");
                ensure!((0.02..=0.98).contains(ratio), "Invalid split ratio");
                first.validate(seen, depth + 1)?;
                second.validate(seen, depth + 1)?;
            }
        }
        Ok(())
    }

    pub fn split(&mut self, at: Id, next: Id, edge: Edge, ratio: f64) -> Result<()> {
        match self {
            Self::Pane { id } if *id == at => {
                let (a, b) = if edge.before() {
                    (next, at)
                } else {
                    (at, next)
                };
                *self = Self::Split {
                    id: Id::new_v4(),
                    axis: edge.axis(),
                    ratio,
                    first: Box::new(Self::leaf(a)),
                    second: Box::new(Self::leaf(b)),
                };
                Ok(())
            }
            Self::Split { first, second, .. } => {
                let child = if first.contains(at) { first } else { second };
                child.split(at, next, edge, ratio)
            }
            _ => bail!("The split target has moved."),
        }
    }

    pub fn without(self, needle: Id) -> Option<Self> {
        match self {
            Self::Pane { id } => (id != needle).then_some(self),
            Self::Split {
                id,
                axis,
                ratio,
                first,
                second,
            } => {
                if first.contains(needle) {
                    let Some(a) = first.without(needle) else {
                        return Some(*second);
                    };
                    Some(Self::Split {
                        id,
                        axis,
                        ratio,
                        first: Box::new(a),
                        second,
                    })
                } else {
                    let Some(b) = second.without(needle) else {
                        return Some(*first);
                    };
                    Some(Self::Split {
                        id,
                        axis,
                        ratio,
                        first,
                        second: Box::new(b),
                    })
                }
            }
        }
    }

    pub fn swap(&mut self, a: Id, b: Id) {
        match self {
            Self::Pane { id } if *id == a => *id = b,
            Self::Pane { id } if *id == b => *id = a,
            Self::Split { first, second, .. } => {
                first.swap(a, b);
                second.swap(a, b);
            }
            _ => {}
        }
    }

    pub fn divider(&self, pane: Id, axis: Option<Axis>) -> Option<Id> {
        let Self::Split {
            id,
            axis: own,
            first,
            second,
            ..
        } = self
        else {
            return None;
        };
        let child = if first.contains(pane) { first } else { second };
        child
            .divider(pane, axis)
            .or_else(|| axis.is_none_or(|a| a == *own).then_some(*id))
    }

    pub fn set_ratio(&mut self, key: Id, value: f64) -> bool {
        let Self::Split {
            id,
            ratio,
            first,
            second,
            ..
        } = self
        else {
            return false;
        };
        if *id == key {
            *ratio = value.clamp(0.02, 0.98);
            return true;
        }
        first.set_ratio(key, value) || second.set_ratio(key, value)
    }

    pub fn flip(&mut self, key: Id, rotate: bool) {
        if let Self::Split {
            id,
            axis,
            ratio,
            first,
            second,
        } = self
        {
            if *id == key {
                if rotate {
                    *axis = if *axis == Axis::X { Axis::Y } else { Axis::X };
                } else {
                    std::mem::swap(first, second);
                    *ratio = 1. - *ratio;
                }
            } else {
                first.flip(key, rotate);
                second.flip(key, rotate);
            }
        }
    }

    fn minimum(&self, along: Axis) -> f64 {
        match self {
            Self::Pane { .. } => {
                if along == Axis::X {
                    225.
                } else {
                    145.
                }
            }
            Self::Split {
                axis,
                first,
                second,
                ..
            } => {
                let (a, b) = (first.minimum(along), second.minimum(along));
                if *axis == along {
                    a + b + GUTTER
                } else {
                    a.max(b)
                }
            }
        }
    }

    pub fn arrange(&self, bounds: Rect) -> Geometry {
        let mut result = Geometry::default();
        self.place(bounds, &mut result);
        result
    }

    fn place(&self, bounds: Rect, result: &mut Geometry) {
        match self {
            Self::Pane { id } => {
                result.panes.insert(*id, bounds);
            }
            Self::Split {
                id,
                axis,
                ratio,
                first,
                second,
            } => {
                let axis = *axis;
                let (start, extent) = bounds.span(axis);
                let gap = GUTTER.min(extent / 3.);
                let room = extent - gap;
                let a = first.minimum(axis);
                let b = second.minimum(axis);
                // Scale minima together in a small window. Preserve the chosen
                // ratio so it takes effect again as the window grows.
                let (min, max) = if room <= a + b {
                    let share = a / (a + b);
                    (share, share)
                } else {
                    (a / room, 1. - b / room)
                };
                let cut = (room * ratio.clamp(min, max)).round().clamp(0., room);
                let rect = bounds.clipped(axis, start + cut, gap);
                result.dividers.insert(
                    *id,
                    Divider {
                        axis,
                        bounds,
                        rect,
                        min,
                        max,
                    },
                );
                first.place(bounds.clipped(axis, start, cut), result);
                second.place(bounds.clipped(axis, start + cut + gap, room - cut), result);
            }
        }
    }
}

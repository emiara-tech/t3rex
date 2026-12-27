use super::api::demo_field::{Events, Implementation, Props};
use exact_linux::desktop::views::gtk::{self, prelude::*};

pub struct DemoField(gtk::Entry);

impl Implementation for DemoField {
    fn new(events: Events) -> Self {
        let entry = gtk::Entry::new();
        entry.connect_activate(move |input| events.emit_submitted(input.text().into()));
        Self(entry)
    }

    fn widget(&self) -> gtk::Widget {
        self.0.clone().upcast()
    }

    fn update(&mut self, _: Props) {}
}

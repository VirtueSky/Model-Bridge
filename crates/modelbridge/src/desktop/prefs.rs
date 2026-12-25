//! Desktop-only preferences in `<data>/desktop.json`. Server settings stay in
//! the database, where the CLI sees them too.

use std::path::{Path, PathBuf};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::util::write_atomic;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Values {
    pub theme: Theme,
    pub language: Language,
    pub launch_at_login: bool,
    pub background_mode: bool,
    pub auto_start_server: bool,
    pub wizard_completed: bool,
    pub first_close_notice_shown: bool,
    pub auto_check_updates: bool,
    pub skipped_update_version: Option<String>,
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    System,
    Light,
    Dark,
}
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Vi,
    En,
}

impl Default for Values {
    fn default() -> Self {
        Values {
            theme: Theme::System,
            language: Language::Vi,
            launch_at_login: false,
            background_mode: true,
            auto_start_server: true,
            wizard_completed: false,
            first_close_notice_shown: false,
            auto_check_updates: true,
            skipped_update_version: None,
        }
    }
}

pub struct Prefs {
    file: PathBuf,
    values: Mutex<Values>,
}

fn merge(base: &Values, patch: &Map<String, Value>) -> Option<Values> {
    let mut v = serde_json::to_value(base).ok()?;
    v.as_object_mut()?.extend(patch.clone());
    serde_json::from_value(v).ok()
}

impl Prefs {
    pub fn load(data_dir: &Path) -> Self {
        let file = data_dir.join("desktop.json");
        let stored: Map<String, Value> =
            std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok()).unwrap_or_default();
        let mut values = Values::default();
        // Key by key: one unreadable value must not reset the others.
        for (k, v) in stored {
            values = merge(&values, &Map::from_iter([(k, v)])).unwrap_or(values);
        }
        Prefs { file, values: Mutex::new(values) }
    }

    pub fn get(&self) -> Values {
        self.values.lock().clone()
    }

    /// `None` when the patch has unknown keys or wrong types.
    pub fn set(&self, patch: &Map<String, Value>) -> Option<std::io::Result<Values>> {
        let mut values = self.values.lock();
        let next = merge(&values, patch)?;
        let text = serde_json::to_string_pretty(&next).ok()?;
        Some(write_atomic(&self.file, &text).map(|()| {
            *values = next.clone();
            next
        }))
    }

    pub fn set_one(&self, key: &str, value: impl Into<Value>) {
        let _ = self.set(&Map::from_iter([(key.to_string(), value.into())]));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_valid_values_and_rejects_bad_patches() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("desktop.json"), r#"{"theme":"neon","language":"en","old":1}"#).unwrap();
        let p = Prefs::load(dir.path());
        assert_eq!(p.get(), Values { language: Language::En, ..Default::default() });
        assert!(p.set(json!({"theme": 5}).as_object().unwrap()).is_none());
        assert!(p.set(json!({"nope": true}).as_object().unwrap()).is_none());
        p.set_one("theme", "dark");
        assert_eq!(Prefs::load(dir.path()).get().theme, Theme::Dark);
    }
}

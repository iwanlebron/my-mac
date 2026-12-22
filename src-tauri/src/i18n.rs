use core_foundation::{array::CFArray, base::TCFType, string::CFString};
use core_foundation_sys::locale::CFLocaleCopyPreferredLanguages;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Language {
    #[default]
    #[serde(rename = "system")]
    System,
    #[serde(rename = "zh-CN")]
    Chinese,
    #[serde(rename = "en")]
    English,
}

fn system_language() -> Language {
    // Core Foundation returns an owned array of language identifiers (CFStrings).
    let raw = unsafe { CFLocaleCopyPreferredLanguages() };
    if raw.is_null() {
        return Language::English;
    }
    let languages = unsafe { CFArray::<CFString>::wrap_under_create_rule(raw) };
    let primary = languages.get(0).map(|s| s.to_string()).unwrap_or_default();
    if primary.split(['-', '_']).next() == Some("zh") {
        Language::Chinese
    } else {
        Language::English
    }
}

// All windows, native menus and background task messages share the same locale.
static ENGLISH: AtomicBool = AtomicBool::new(false);

pub fn apply(language: Language) -> bool {
    let resolved = match language {
        Language::System => system_language(),
        explicit => explicit,
    };
    let english = resolved == Language::English;
    ENGLISH.swap(english, Ordering::Relaxed) != english
}

#[tauri::command]
pub fn get_locale() -> Language {
    if ENGLISH.load(Ordering::Relaxed) {
        Language::English
    } else {
        Language::Chinese
    }
}

pub fn tr<'a>(zh: &'a str, en: &'a str) -> &'a str {
    if get_locale() == Language::English {
        en
    } else {
        zh
    }
}

// Keep format placeholders checked by rustc in both languages.
macro_rules! tr_format {
    ($zh:literal, $en:literal $(, $arg:expr)* $(,)?) => {
        if $crate::i18n::get_locale() == $crate::i18n::Language::English {
            format!($en $(, $arg)*)
        } else {
            format!($zh $(, $arg)*)
        }
    };
}
pub(crate) use tr_format;

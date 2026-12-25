//! Host-side copy for messages shown after the backend is gone. Reads the same Paraglide
//! message files as the web UI and the `language` saved in the backend's settings.json.

use tauri::AppHandle;

const FALLBACK: &str = "en";

const LOCALES: &[(&str, &str)] = &[
    ("de", include_str!("../../../client/messages/de.json")),
    ("en", include_str!("../../../client/messages/en.json")),
    ("es", include_str!("../../../client/messages/es.json")),
    ("fi", include_str!("../../../client/messages/fi.json")),
    ("fr", include_str!("../../../client/messages/fr.json")),
    ("hi", include_str!("../../../client/messages/hi.json")),
    ("it", include_str!("../../../client/messages/it.json")),
    ("ja", include_str!("../../../client/messages/ja.json")),
    ("ko", include_str!("../../../client/messages/ko.json")),
    ("nl", include_str!("../../../client/messages/nl.json")),
    ("pl", include_str!("../../../client/messages/pl.json")),
    ("pt-BR", include_str!("../../../client/messages/pt-BR.json")),
    ("pt-PT", include_str!("../../../client/messages/pt-PT.json")),
    ("ru", include_str!("../../../client/messages/ru.json")),
    ("uk", include_str!("../../../client/messages/uk.json")),
    ("zh-CN", include_str!("../../../client/messages/zh-CN.json")),
];

pub fn language(app: &AppHandle) -> String {
    crate::backend::data_directory(app)
        .ok()
        .and_then(|dir| std::fs::read_to_string(dir.join("settings.json")).ok())
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|settings| settings.get("language")?.as_str().map(str::to_owned))
        .unwrap_or_else(|| FALLBACK.to_owned())
}

fn lookup(language: &str, key: &str) -> Option<String> {
    let (_, source) = LOCALES.iter().find(|(code, _)| *code == language)?;
    let messages: serde_json::Value = serde_json::from_str(source).ok()?;
    messages.get(key)?.as_str().map(str::to_owned)
}

pub fn message(language: &str, key: &str, params: &[(&str, &str)]) -> String {
    let mut text = lookup(language, key)
        .or_else(|| lookup(FALLBACK, key))
        .unwrap_or_else(|| key.to_owned());
    for (name, value) in params {
        text = text.replace(&format!("{{{name}}}"), value);
    }
    text
}

#[cfg(test)]
mod tests {
    use super::{message, LOCALES};

    const KEYS: &[&str] = &[
        "desktop_crash_notification_title",
        "desktop_crash_notification_body",
        "desktop_failure_dialog_title",
        "desktop_crash_dialog_message",
        "desktop_startup_waiting",
        "desktop_startup_wait_timeout",
        "desktop_startup_data_in_use",
        "desktop_startup_data_in_use_unknown",
    ];

    #[test]
    fn every_locale_has_the_host_messages() {
        for (code, source) in LOCALES {
            let messages: serde_json::Value = serde_json::from_str(source).expect(code);
            for key in KEYS {
                assert!(messages.get(key).and_then(|value| value.as_str()).is_some(), "{code} lacks {key}");
            }
        }
    }

    #[test]
    fn fills_params_and_falls_back_to_english() {
        let text = message("xx", "desktop_crash_dialog_message", &[("status", "exit code: 3")]);
        assert!(text.contains("exit code: 3"));
        assert!(!text.contains("{status}"));
    }
}

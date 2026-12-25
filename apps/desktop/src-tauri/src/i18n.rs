//! Host-side copy for messages shown after the backend is gone. Reads the same Paraglide
//! message files as the web UI and the `language` saved in the backend's settings.json.

use tauri::AppHandle;

const FALLBACK: &str = "en";

const LOCALES: &[(&str, &str)] = &[
    ("de", include_str!("../../../../packages/client-platform/messages/de.json")),
    ("en", include_str!("../../../../packages/client-platform/messages/en.json")),
    ("es", include_str!("../../../../packages/client-platform/messages/es.json")),
    ("fi", include_str!("../../../../packages/client-platform/messages/fi.json")),
    ("fr", include_str!("../../../../packages/client-platform/messages/fr.json")),
    ("hi", include_str!("../../../../packages/client-platform/messages/hi.json")),
    ("it", include_str!("../../../../packages/client-platform/messages/it.json")),
    ("ja", include_str!("../../../../packages/client-platform/messages/ja.json")),
    ("ko", include_str!("../../../../packages/client-platform/messages/ko.json")),
    ("nl", include_str!("../../../../packages/client-platform/messages/nl.json")),
    ("pl", include_str!("../../../../packages/client-platform/messages/pl.json")),
    ("pt-BR", include_str!("../../../../packages/client-platform/messages/pt-BR.json")),
    ("pt-PT", include_str!("../../../../packages/client-platform/messages/pt-PT.json")),
    ("ru", include_str!("../../../../packages/client-platform/messages/ru.json")),
    ("uk", include_str!("../../../../packages/client-platform/messages/uk.json")),
    ("zh-CN", include_str!("../../../../packages/client-platform/messages/zh-CN.json")),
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

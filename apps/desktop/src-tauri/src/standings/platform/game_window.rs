//! Which window belongs to the game.

use crate::standings::layout::Game;

pub struct Candidate<W> {
    pub window: W,
    /// File name of the program, or `None` when the system hides it.
    pub process: Option<String>,
    /// Pixels of the client area.
    pub size: u64,
}

fn processes(game: Game) -> &'static [&'static str] {
    match game {
        Game::Forza => &[
            "forzamotorsport.exe",
            "forza_steamworks_release_final.exe",
            "forza_gaming.desktop.x64_release_final.exe",
        ],
        Game::AcEvo => &["assettocorsaevo.exe"],
    }
}

fn title(game: Game) -> &'static str {
    match game {
        Game::Forza => "forza motorsport",
        Game::AcEvo => "assetto corsa evo",
    }
}

/// The largest window of the game's program. Another window with the game's title counts only when
/// that program has none.
pub fn choose<W>(
    game: Game,
    candidates: Vec<Candidate<W>>,
    title_of: impl Fn(&W) -> String,
) -> Option<W> {
    let (of_game, others): (Vec<_>, Vec<_>) = candidates.into_iter().partition(|candidate| {
        candidate.process.as_ref().is_some_and(|process| {
            processes(game)
                .iter()
                .any(|name| process.eq_ignore_ascii_case(name))
        })
    });
    largest(of_game.into_iter()).or_else(|| {
        largest(others.into_iter().filter(|candidate| {
            let window_title = || title_of(&candidate.window).trim().to_lowercase();
            match &candidate.process {
                Some(process) => {
                    !process.eq_ignore_ascii_case("explorer.exe") && window_title() == title(game)
                }
                // A protected game process hides its name; browsers and folders do not.
                None => window_title().contains(title(game)),
            }
        }))
    })
}

fn largest<W>(candidates: impl Iterator<Item = Candidate<W>>) -> Option<W> {
    candidates
        .max_by_key(|candidate| candidate.size)
        .map(|candidate| candidate.window)
}

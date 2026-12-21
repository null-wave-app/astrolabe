mod clone_progress;
mod command_log;
mod commands;
mod domain;
mod git;
mod image_export;
mod language_export;
mod jobs;
mod local_files;
mod standalone;
mod terminal;
mod terminal_image;
mod util;
mod viewer_plugins;

use commands::AppState;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Process/run entry is captured before Builder creates the native app and WebView.
    commands::record_native_run_entry_epoch_ms();
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            commands::record_native_setup_epoch_ms();
            // コマンド監査ログの出力先を初期化する。解決に失敗した場合は
            // ログを無効のままにして続行する（機能を壊さない）。
            let dir = app
                .path()
                .app_log_dir()
                .or_else(|_| app.path().app_data_dir());
            if let Ok(dir) = dir {
                if std::fs::create_dir_all(&dir).is_ok() {
                    command_log::init(dir.join("command-log.jsonl"));
                }
            }

            // ログ初期化の**後**に、前回が正常終了だったかを判定して起動マーカーを書く。
            // webview のクラッシュ（STATUS_BREAKPOINT 等）ではフロントの終了処理が
            // 走らないため、終了マーカーの欠落＝異常終了として検出できる。
            // AppState は判定結果を保持する必要があるのでここで manage する
            // （`.manage()` は setup より先に走ってしまい、ログ未初期化になる）。
            let previous_session_crashed = command_log::begin_session(env!("CARGO_PKG_VERSION"));
            app.manage(AppState {
                previous_session_crashed,
                ..Default::default()
            });
            app.manage(terminal::TerminalManager::default());
            app.manage(terminal_image::PastedImages::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::startup_native_timing,
            commands::open_repo,
            standalone::inspect_workspace,
            standalone::local_list_dir,
            standalone::local_list_files,
            standalone::local_file_size,
            standalone::local_file_content,
            standalone::local_file_data_url,
            standalone::local_file_psd_bytes,
            standalone::local_spreadsheet_model,
            standalone::local_spreadsheet_part,
            standalone::local_write_file,
            standalone::local_grep,
            commands::clone,
            commands::cancel_clone,
            commands::cancel_job,
            commands::init,
            commands::remove_index_lock,
            commands::current_repo,
            commands::log,
            commands::list_files,
            commands::browse_list_dir,
            commands::browse_list_files,
            commands::status,
            commands::diff,
            commands::diff_files,
            commands::remerge_diff_paths,
            commands::file_size,
            commands::file_content,
            commands::file_content_force_text,
            commands::grep,
            commands::file_data_url,
            commands::file_psd_bytes,
            commands::spreadsheet_model,
            commands::spreadsheet_part,
            commands::merge_base,
            commands::unpushed_commits,
            commands::stage,
            commands::stage_all,
            commands::staged_size,
            commands::staged_file_sizes,
            commands::unstage,
            commands::unstage_all,
            commands::discard,
            commands::restore_source,
            commands::delete_untracked,
            commands::clean_all,
            commands::apply_patch,
            commands::commit,
            commands::resolve_ours,
            commands::resolve_theirs,
            commands::recreate_conflict,
            commands::conflict_sides,
            commands::branches,
            commands::create_branch,
            commands::rename_branch,
            commands::delete_branch,
            commands::switch_branch,
            commands::fetch,
            commands::pull,
            commands::push,
            commands::merge,
            commands::update_branch,
            commands::fetch_remote_to_local,
            commands::add_worktree,
            commands::create_worktree,
            commands::remove_worktree,
            commands::worktree_list,
            commands::merge_preview,
            commands::fanout_merge,
            commands::push_branches,
            commands::reset_to,
            commands::revert_commit,
            commands::cherry_pick,
            commands::checkout_commit,
            commands::create_tag,
            commands::delete_tag,
            commands::tags,
            commands::stashes,
            commands::stash_create,
            commands::stash_apply,
            commands::stash_pop,
            commands::stash_drop,
            commands::stash_clear,
            commands::commit_count,
            commands::eol_info,
            commands::renormalize,
            commands::write_file,
            commands::get_config,
            commands::set_config,
            commands::read_config_file,
            commands::write_config_file,
            commands::config_entries,
            commands::remotes,
            commands::add_remote,
            commands::remove_remote,
            commands::set_remote_url,
            commands::add_known_host,
            commands::ssh_keys,
            commands::ssh_keygen,
            commands::read_ssh_config,
            commands::write_ssh_config,
            commands::known_hosts_list,
            commands::broken_diff_drivers,
            commands::command_history,
            commands::git_available,
            commands::log_ui_event,
            commands::previous_session_crashed,
            commands::command_log_path,
            commands::mark_clean_shutdown,
            commands::command_log_tail,
            commands::merge_in_progress,
            commands::merge_abort,
            commands::open_path_with,
            commands::probe_url,
            viewer_plugins::list_viewer_plugins,
            viewer_plugins::load_viewer_plugin,
            viewer_plugins::viewer_plugin_directory,
            viewer_plugins::plugin_file_bytes,
            terminal::run_command,
            terminal::terminal_create,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_acknowledge,
            terminal::terminal_close,
            terminal_image::terminal_save_image,
            image_export::save_image_diff_png,
            language_export::write_language_template,
            clone_progress::clone_with_progress,
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app, event| {
            // WebView の pagehide/invoke は終了時に破棄されることがあるため、
            // ネイティブのイベントループが正常終了した時点で同期的に記録する。
            if matches!(event, tauri::RunEvent::Exit) {
                app.state::<terminal::TerminalManager>().close_all();
                app.state::<terminal_image::PastedImages>().clear();
                command_log::end_session();
            }
        });
}

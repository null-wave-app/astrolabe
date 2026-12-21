use tauri_plugin_dialog::DialogExt;

// The frontend never supplies a write path. Only write to the native picker result.
#[tauri::command]
pub async fn write_language_template(
    app: tauri::AppHandle,
    contents: String,
) -> Result<bool, String> {
    if contents.len() > 2 * 1024 * 1024 {
        return Err("JSON exceeds 2 MiB".into());
    }
    let pack: serde_json::Value = serde_json::from_str(&contents).map_err(|e| e.to_string())?;
    if !pack["translations"].is_object() || !pack["locale"].is_string() {
        return Err("Invalid language template".into());
    }
    let Some(file) = app
        .dialog()
        .file()
        .set_file_name("astrolabe-language.json")
        .add_filter("JSON", &["json"])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    if !path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("json"))
    {
        return Err("Expected a .json file".into());
    }
    std::fs::write(path, contents).map_err(|e| e.to_string())?;
    Ok(true)
}

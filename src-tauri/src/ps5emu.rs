//! Verified installer for official Windows builds of experimental PS5 projects.
//! It downloads only allow-listed GitHub release assets and verifies their SHA-256
//! digest before extracting them into the launcher's per-user data directory.

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Manager};
use std::os::windows::process::CommandExt;

struct Project {
    id: &'static str,
    name: &'static str,
    repo: &'static str,
    asset_suffix: &'static str,
    summary: &'static str,
}

const PROJECTS: [Project; 3] = [
    Project {
        id: "kytyps5",
        name: "KytyPS5",
        repo: "KytyPS5/KytyPS5",
        asset_suffix: "Windows-x64.zip",
        summary: "Open-source PS5 translation layer. Early-stage compatibility; Windows builds are published as ZIP archives.",
    },
    Project {
        id: "sharpemu",
        name: "SharpEmu",
        repo: "sharpemu/sharpemu",
        asset_suffix: "win-x64.zip",
        summary: "Experimental PS5 emulator for Windows x64. Requires a Vulkan-capable GPU and current drivers.",
    },
    Project {
        id: "ps5pcem",
        name: "PS5PCEM",
        repo: "iStark/PS5PCEM",
        asset_suffix: "windows-x64-portable.zip",
        summary: "Experimental PS5 emulator for Windows x64. Portable build; hardware requirements are listed by the project.",
    },
];

fn project(id: &str) -> Result<&'static Project, String> {
    PROJECTS.iter().find(|p| p.id == id).ok_or_else(|| "Unknown PS5 emulator project.".to_string())
}

fn safe_tag(tag: &str) -> bool {
    !tag.is_empty()
        && tag.len() <= 100
        && tag.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
}

fn powershell() -> PathBuf {
    PathBuf::from(std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_string()))
        .join("System32")
        .join("WindowsPowerShell")
        .join("v1.0")
        .join("powershell.exe")
}

fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

async fn latest_release(p: &'static Project) -> Result<Value, String> {
    let url = format!("https://api.github.com/repos/{}/releases/latest", p.repo);
    let response = reqwest::Client::new()
        .get(url)
        .header("User-Agent", "PS5-Game-Launcher")
        .header("Accept", "application/vnd.github+json")
        .timeout(std::time::Duration::from_secs(20))
        .send()
        .await
        .map_err(|e| format!("Could not reach GitHub: {e}"))?;
    if response.status().as_u16() == 403 || response.status().as_u16() == 429 {
        return Err("GitHub rate limit reached. Try again later.".into());
    }
    if !response.status().is_success() {
        return Err(format!("GitHub release lookup failed ({}).", response.status()));
    }
    let release: Value = response.json().await.map_err(|e| format!("Invalid GitHub release response: {e}"))?;
    let tag = release["tag_name"].as_str().unwrap_or("");
    if !safe_tag(tag) || release["draft"] == true {
        return Err(format!("The latest {} release is not installable.", p.name));
    }
    Ok(release)
}

fn windows_asset(p: &'static Project, release: &Value) -> Result<Value, String> {
    let assets = release["assets"].as_array().ok_or("The release has no assets.")?;
    let suffix = p.asset_suffix.to_ascii_lowercase();
    let asset = assets
        .iter()
        .find(|a| a["name"].as_str().unwrap_or("").to_ascii_lowercase().ends_with(&suffix))
        .ok_or_else(|| format!("No official Windows x64 archive was attached to {}'s latest release.", p.name))?;
    let url = asset["browser_download_url"].as_str().unwrap_or("");
    let official_release_prefix = format!("https://github.com/{}/releases/download/", p.repo);
    if !url.starts_with(&official_release_prefix) {
        return Err("The release asset is not hosted in this project's official GitHub Releases.".into());
    }
    let digest = asset["digest"].as_str().unwrap_or("");
    if !digest.strip_prefix("sha256:").is_some_and(|h| h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit())) {
        return Err("This release has no valid SHA-256 digest. The launcher will not install an unverified archive.".into());
    }
    Ok(asset.clone())
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map(|p| p.join("PS5Emulators")).map_err(|e| e.to_string())
}

fn contains_windows_executable(root: &Path) -> Result<bool, String> {
    let mut pending = vec![root.to_path_buf()];
    while let Some(directory) = pending.pop() {
        let entries = fs::read_dir(&directory).map_err(|e| e.to_string())?;
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let file_type = entry.file_type().map_err(|e| e.to_string())?;
            if file_type.is_file()
                && entry.path().extension().and_then(|ext| ext.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
            {
                return Ok(true);
            }
            // Do not follow symlinks while inspecting extracted archives.
            if file_type.is_dir() {
                pending.push(entry.path());
            }
        }
    }
    Ok(false)
}

fn installed(p: &'static Project, base: &Path) -> Option<(String, PathBuf)> {
    let manifest = fs::read_to_string(base.join(p.id).join("current.json")).ok()?;
    let value: Value = serde_json::from_str(&manifest).ok()?;
    let tag = value["tag"].as_str()?;
    if !safe_tag(tag) {
        return None;
    }
    let dir = base.join(p.id).join(tag);
    dir.is_dir().then(|| (tag.to_string(), dir))
}

pub async fn state(app: &AppHandle) -> Result<Value, String> {
    let base = data_dir(app)?;
    let mut items = Vec::with_capacity(PROJECTS.len());
    for p in PROJECTS.iter() {
        let current = installed(p, &base);
        match latest_release(p).await.and_then(|release| {
            let asset = windows_asset(p, &release)?;
            Ok((release, asset))
        }) {
            Ok((release, asset)) => {
                let latest = release["tag_name"].as_str().unwrap_or("").to_string();
                let installed_version = current.as_ref().map(|v| v.0.clone());
                items.push(json!({
                    "id": p.id,
                    "name": p.name,
                    "summary": p.summary,
                    "latestVersion": latest,
                    "releaseUrl": release["html_url"].as_str().unwrap_or(""),
                    "publishedAt": release["published_at"].as_str(),
                    "size": asset["size"].as_u64().unwrap_or(0),
                    "installedVersion": installed_version,
                    "installedDir": current.as_ref().map(|v| v.1.to_string_lossy().to_string()),
                    "installed": current.is_some(),
                    "updateAvailable": current.as_ref().is_some_and(|v| v.0 != latest),
                }));
            }
            Err(error) => {
                items.push(json!({
                    "id": p.id,
                    "name": p.name,
                    "summary": p.summary,
                    "latestVersion": Value::Null,
                    "releaseUrl": format!("https://github.com/{}/releases", p.repo),
                    "installedVersion": current.as_ref().map(|v| v.0.clone()),
                    "installedDir": current.as_ref().map(|v| v.1.to_string_lossy().to_string()),
                    "installed": current.is_some(),
                    "updateAvailable": false,
                    "error": error,
                }));
            }
        }
    }
    Ok(json!({ "projects": items }))
}

fn progress(app: &AppHandle, id: &str, phase: &str, amount: Option<f64>, message: &str) {
    crate::util::send(app, "ps5emu:progress", json!({
        "id": id,
        "phase": phase,
        "progress": amount,
        "message": message,
    }));
}

pub async fn install(app: &AppHandle, id: &str) -> Result<Value, String> {
    let p = project(id)?;
    let release = latest_release(p).await?;
    let asset = windows_asset(p, &release)?;
    let tag = release["tag_name"].as_str().unwrap_or("").to_string();
    if !safe_tag(&tag) {
        return Err("The release tag contains unsafe characters.".into());
    }

    let base = data_dir(app)?;
    let project_dir = base.join(p.id);
    let destination = project_dir.join(&tag);
    fs::create_dir_all(&project_dir).map_err(|e| e.to_string())?;
    if destination.is_dir() {
        if contains_windows_executable(&destination)? {
            fs::write(project_dir.join("current.json"), serde_json::to_vec_pretty(&json!({ "tag": tag } )).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            return Ok(json!({ "id": p.id, "name": p.name, "version": tag, "dir": destination.to_string_lossy(), "alreadyInstalled": true }));
        }
        // Do not reuse an interrupted or invalid install directory.
        fs::remove_dir_all(&destination).map_err(|e| e.to_string())?;
    }

    let asset_name = asset["name"].as_str().unwrap_or("");
    if asset_name.is_empty() || asset_name.contains('/') || asset_name.contains('\\') || asset_name.contains("..") {
        return Err("The release asset name is invalid.".into());
    }
    let download_url = asset["browser_download_url"].as_str().unwrap_or("").to_string();
    let expected = asset["digest"].as_str().unwrap_or("").trim_start_matches("sha256:").to_ascii_lowercase();
    let size = asset["size"].as_u64().unwrap_or(0);
    let temp_root = std::env::temp_dir().join("PS5GameLauncher-Emulators");
    fs::create_dir_all(&temp_root).map_err(|e| e.to_string())?;
    let archive = temp_root.join(format!("{}-{}.zip", p.id, tag));
    let stage = temp_root.join(format!("extract-{}-{}", p.id, tag));
    let app_for_download = app.clone();
    let id_for_download = p.id.to_string();
    let url_for_download = download_url.clone();
    let archive_for_download = archive.clone();
    progress(app, p.id, "downloading", Some(0.0), "Downloading official release…");

    let download_result = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let script = format!(
            "$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri {} -OutFile {} -UseBasicParsing -TimeoutSec 1800",
            ps_quote(&url_for_download), ps_quote(&archive_for_download.to_string_lossy())
        );
        let mut child = Command::new(powershell())
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script])
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| format!("Could not start the Windows downloader: {e}"))?;
        let mut last_percent = 0u8;
        let status = loop {
            if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
                break status;
            }
            let downloaded = fs::metadata(&archive_for_download).map(|m| m.len()).unwrap_or(0);
            if size > 0 {
                let percent = ((downloaded.saturating_mul(100) / size).min(99)) as u8;
                if percent > last_percent {
                    last_percent = percent;
                    progress(&app_for_download, &id_for_download, "downloading", Some(percent as f64 / 100.0), &format!("{percent}%"));
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(250));
        };
        if !status.success() {
            return Err(format!("The download process failed with {status}."));
        }

        let mut file = fs::File::open(&archive_for_download).map_err(|e| e.to_string())?;
        let mut digest = Sha256::new();
        let mut buffer = [0u8; 1024 * 1024];
        let mut downloaded = 0u64;
        loop {
            let n = file.read(&mut buffer).map_err(|e| e.to_string())?;
            if n == 0 { break; }
            digest.update(&buffer[..n]);
            downloaded = downloaded.saturating_add(n as u64);
        }
        if size > 0 && downloaded != size {
            let _ = fs::remove_file(&archive_for_download);
            return Err("The downloaded file size does not match the GitHub release metadata.".into());
        }
        let actual = format!("{:x}", digest.finalize());
        if actual != expected {
            let _ = fs::remove_file(&archive_for_download);
            return Err("SHA-256 verification failed. The archive was deleted and was not installed.".into());
        }
        Ok(())
    }).await.map_err(|e| e.to_string())?;
    if let Err(error) = download_result {
        let _ = fs::remove_file(&archive);
        progress(app, p.id, "error", None, &error);
        return Err(error);
    }

    progress(app, p.id, "verifying", Some(1.0), "SHA-256 verified");
    let _ = fs::remove_dir_all(&stage);
    fs::create_dir_all(&stage).map_err(|e| e.to_string())?;
    progress(app, p.id, "extracting", None, "Extracting archive…");

    let archive_for_extract = archive.clone();
    let stage_for_extract = stage.clone();
    let extract_result = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let script = format!(
            "Expand-Archive -LiteralPath {} -DestinationPath {} -Force",
            ps_quote(&archive_for_extract.to_string_lossy()),
            ps_quote(&stage_for_extract.to_string_lossy())
        );
        let status = Command::new(powershell())
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &script])
            .creation_flags(0x08000000)
            .status()
            .map_err(|e| format!("Could not start archive extraction: {e}"))?;
        if !status.success() {
            return Err(format!("Archive extraction failed with {status}."));
        }
        if fs::read_dir(&stage_for_extract).map_err(|e| e.to_string())?.next().is_none() {
            return Err("The release archive was empty.".into());
        }
        if !contains_windows_executable(&stage_for_extract)? {
            return Err("The release archive contains no Windows executable. It was not installed.".into());
        }
        Ok(())
    }).await.map_err(|e| e.to_string())?;
    if let Err(error) = extract_result {
        let _ = fs::remove_dir_all(&stage);
        let _ = fs::remove_file(&archive);
        progress(app, p.id, "error", None, &error);
        return Err(error);
    }

    if destination.exists() {
        fs::remove_dir_all(&destination).map_err(|e| e.to_string())?;
    }
    fs::rename(&stage, &destination).map_err(|e| e.to_string())?;
    let manifest_tmp = project_dir.join("current.tmp");
    fs::write(&manifest_tmp, serde_json::to_vec_pretty(&json!({
        "tag": tag,
        "installedAtUnixMs": now_unix_ms(),
    })).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let manifest_path = project_dir.join("current.json");
    if manifest_path.exists() {
        fs::remove_file(&manifest_path).map_err(|e| e.to_string())?;
    }
    fs::rename(&manifest_tmp, &manifest_path).map_err(|e| e.to_string())?;
    let _ = fs::remove_file(&archive);
    progress(app, p.id, "complete", Some(1.0), "Installation complete");
    Ok(json!({ "id": p.id, "name": p.name, "version": tag, "dir": destination.to_string_lossy(), "alreadyInstalled": false }))
}

fn now_unix_ms() -> u128 {
    // Millisecond precision is sufficient for an installation manifest.
    let millis = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_millis();
    millis
}

pub fn launch(app: &AppHandle, id: &str, executable: &str, game_path: &str) -> Result<Value, String> {
    let p = project(id)?;
    let base = data_dir(app)?;
    let (_, root) = installed(p, &base).ok_or_else(|| format!("{} is not installed.", p.name))?;
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let exe = PathBuf::from(executable).canonicalize().map_err(|_| "Choose a valid Windows executable.".to_string())?;
    if !exe.is_file() || !exe.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("exe")) {
        return Err("Choose a valid Windows executable.".into());
    }
    if !exe.starts_with(&root) {
        return Err("The selected program must be inside this emulator installation folder.".into());
    }

    let mut command = Command::new(&exe);
    command.current_dir(exe.parent().unwrap_or(&root));
    if p.id == "sharpemu" {
        let game = PathBuf::from(game_path).canonicalize().map_err(|_| "Choose a PS5 game file you are legally entitled to use.".to_string())?;
        let extension = game.extension().and_then(|x| x.to_str()).unwrap_or("").to_ascii_lowercase();
        if !["bin", "pkg", "exfat", "zar"].contains(&extension.as_str()) {
            return Err("SharpEmu accepts eboot.bin, .pkg, .exfat or .zar files.".into());
        }
        if !game.is_file() {
            return Err("The selected PS5 game path is not a file.".into());
        }
        command.arg(&game).arg("--log-to-file");
    }
    command.spawn().map_err(|e| format!("Could not start {}: {e}", p.name))?;
    Ok(json!({ "id": p.id, "executable": exe.to_string_lossy(), "started": true }))
}

pub fn open_folder(app: &AppHandle, id: &str) -> Result<Value, String> {
    let p = project(id)?;
    let base = data_dir(app)?;
    let target = installed(p, &base).map(|v| v.1).unwrap_or_else(|| base.join(p.id));
    fs::create_dir_all(&target).map_err(|e| e.to_string())?;
    crate::winapi::open_external(&target.to_string_lossy());
    Ok(json!({ "path": target.to_string_lossy() }))
}

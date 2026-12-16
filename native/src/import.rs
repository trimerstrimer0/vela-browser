//! Local Chromium data import. The renderer receives opaque IDs, never file paths.
use rusqlite::{Connection, ErrorCode, OpenFlags, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::{self, File, Metadata};
use std::io::{BufReader, ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use url::Url;

const BROWSERS: &[(&str, &str, &str)] = &[
    ("chrome", "Google Chrome", "Google/Chrome/User Data"),
    ("yandex", "Яндекс Браузер", "Yandex/YandexBrowser/User Data"),
    ("edge", "Microsoft Edge", "Microsoft/Edge/User Data"),
    ("brave", "Brave", "BraveSoftware/Brave-Browser/User Data"),
];
const BOOKMARK_FILES: [&str; 2] = ["Bookmarks", "AccountBookmarks"];
const MAX_JSON: u64 = 32 * 1024 * 1024;
const MAX_PREFERENCES: u64 = 8 * 1024 * 1024;
const WINDOWS_EPOCH_US: i64 = 11_644_473_600_000_000;
const INVALID: &str = "Профиль не найден или изменился. Обновите список профилей.";
const BAD_BOOKMARKS: &str = "Не удалось прочитать формат закладок исходного браузера.";
const BAD_HISTORY: &str = "История повреждена или имеет неподдерживаемый формат.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Issue {
    Busy,
    Denied,
    Missing,
    Changed,
    Journal,
    Format,
    Read,
    Snapshot,
}
impl Issue {
    fn code(self) -> &'static str {
        match self {
            Self::Busy => "busy",
            Self::Denied => "denied",
            Self::Missing => "missing",
            Self::Changed => "changed",
            Self::Journal => "journal",
            Self::Format => "format",
            Self::Read => "read",
            Self::Snapshot => "snapshot",
        }
    }
    fn message(self) -> &'static str {
        match self {
            Self::Busy => {
                "Файл истории занят. Полностью закройте исходный браузер и повторите импорт."
            }
            Self::Denied => {
                "Нет доступа к файлам истории. Проверьте права на чтение и расположение профиля."
            }
            Self::Missing => "Файл истории не найден. Обновите список профилей.",
            Self::Changed => {
                "История изменялась при чтении. Закройте исходный браузер и повторите импорт."
            }
            Self::Journal => {
                "Не удалось подтвердить целостность журнала истории. Откройте и штатно закройте исходный браузер, затем повторите импорт."
            }
            Self::Format => BAD_HISTORY,
            Self::Read => "Ошибка чтения истории. Проверьте доступность диска и повторите импорт.",
            Self::Snapshot => {
                "Не удалось создать или прочитать временную копию истории. Проверьте свободное место и права на папку Vela."
            }
        }
    }
    fn io(e: std::io::Error) -> Self {
        #[cfg(windows)]
        if matches!(e.raw_os_error(), Some(32 | 33)) {
            return Self::Busy;
        }
        match e.kind() {
            ErrorKind::NotFound => Self::Missing,
            ErrorKind::PermissionDenied => Self::Denied,
            ErrorKind::UnexpectedEof => Self::Changed,
            _ => Self::Read,
        }
    }
}

fn profile_error(e: std::io::Error) -> &'static str {
    match Issue::io(e) {
        Issue::Denied => "Нет доступа к папке профиля исходного браузера.",
        Issue::Busy => "Папка профиля занята. Закройте исходный браузер и повторите поиск.",
        Issue::Missing => INVALID,
        _ => "Не удалось прочитать список профилей. Проверьте доступность диска.",
    }
}

// Open ordinary files only. Never ask for write privileges on source data, or
// change an existing file's permissions or sharing mode to obtain access.
fn open_source(path: &Path) -> Result<File, Issue> {
    let m = fs::symlink_metadata(path).map_err(Issue::io)?;
    if !plain(&m) || !m.is_file() {
        return Err(Issue::Denied);
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x00200000); // FILE_FLAG_OPEN_REPARSE_POINT
    }
    let file = options.open(path).map_err(Issue::io)?;
    let m = file.metadata().map_err(Issue::io)?;
    if !plain(&m) || !m.is_file() {
        return Err(Issue::Denied);
    }
    Ok(file)
}

struct Source {
    id: String,
    browser: &'static str,
    name: String,
    preferences: PathBuf,
    bookmarks: Vec<PathBuf>,
    history: Option<PathBuf>,
}

// Refuse directory junctions as well as symlinks, including at intermediate levels.
fn plain(meta: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        meta.file_attributes() & 0x400 == 0 // FILE_ATTRIBUTE_REPARSE_POINT
    }
    #[cfg(not(windows))]
    {
        !meta.file_type().is_symlink()
    }
}
fn regular(path: &Path, directory: bool) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|m| plain(&m) && if directory { m.is_dir() } else { m.is_file() })
}
fn sources(root: &Path, selected: Option<&str>) -> Result<Vec<Source>, String> {
    if !root.is_absolute() || !regular(root, true) {
        return Err(INVALID.into());
    }
    let mut found = Vec::new();
    let mut unavailable = None;
    'browser: for &(key, browser, relative) in BROWSERS {
        // One unreadable browser directory must not block a different browser.
        if selected.is_some_and(|id| id.split_once(':').map(|(b, _)| b) != Some(key)) {
            continue;
        }
        let mut base = root.to_path_buf();
        for part in relative.split('/') {
            base.push(part);
            match fs::symlink_metadata(&base) {
                Ok(m) if plain(&m) && m.is_dir() => (),
                Err(e) if e.kind() != ErrorKind::NotFound => {
                    unavailable = Some(profile_error(e));
                    continue 'browser;
                }
                _ => continue 'browser,
            }
        }
        let mut children = Vec::new();
        let entries = match fs::read_dir(base) {
            Ok(v) => v,
            Err(e) => {
                unavailable = Some(profile_error(e));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(v) => v,
                Err(e) => {
                    unavailable = Some(profile_error(e));
                    continue;
                }
            };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let number = if name == "Default" {
                None
            } else {
                let Some(n) = name
                    .strip_prefix("Profile ")
                    .and_then(|n| n.parse::<u32>().ok())
                else {
                    continue;
                };
                if name != format!("Profile {n}") {
                    continue;
                }
                Some(n)
            };
            let dir = entry.path();
            if !regular(&dir, true) {
                continue;
            }
            let bookmarks: Vec<_> = BOOKMARK_FILES
                .iter()
                .map(|f| dir.join(f))
                .filter(|p| regular(p, false))
                .collect();
            let history = dir.join("History");
            // Re-check a selected history file when opening it. Missing, denied
            // and redirected files need distinct diagnostics even after a scan.
            let history = (selected.is_some() || regular(&history, false)).then_some(history);
            if !bookmarks.is_empty() || history.is_some() {
                let suffix = number.map_or_else(|| "default".into(), |n| n.to_string());
                children.push((
                    number,
                    Source {
                        id: format!("{key}:{suffix}"),
                        browser,
                        name,
                        preferences: dir.join("Preferences"),
                        bookmarks,
                        history,
                    },
                ));
            }
        }
        children.sort_by_key(|(number, _)| *number);
        found.extend(children.into_iter().map(|(_, src)| src));
    }
    if found.is_empty()
        && let Some(message) = unavailable
    {
        return Err(message.into());
    }
    Ok(found)
}

// Only expose the regular-window preference. Skip every other key while parsing.
#[derive(Deserialize)]
struct Preferences {
    profile: ProfilePreferences,
}
#[derive(Deserialize)]
struct ProfilePreferences {
    #[serde(default, deserialize_with = "present_mode")]
    cookie_controls_mode: Option<u8>,
    block_third_party_cookies: Option<bool>,
}

// Only an absent mode permits the legacy fallback. Explicit null is invalid.
fn present_mode<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<u8>, D::Error> {
    u8::deserialize(d).map(Some)
}

fn third_party_preference(path: &Path) -> Option<bool> {
    let file = open_source(path).ok()?;
    if file.metadata().ok()?.len() > MAX_PREFERENCES {
        return None;
    }
    let mut input = BufReader::new(file.take(MAX_PREFERENCES + 1));
    let prefs: Preferences = serde_json::from_reader(&mut input).ok()?;
    if input.get_ref().limit() == 0 {
        return None; // The file grew past the limit after the metadata check.
    }
    match prefs.profile.cookie_controls_mode {
        Some(1) => Some(true),
        Some(0 | 2) => Some(false), // Mode 2 blocks only in private windows.
        Some(_) => None,
        None => prefs.profile.block_third_party_cookies,
    }
}

pub fn profiles(root: &Path) -> Result<Value, String> {
    Ok(Value::Array(
        sources(root, None)?
            .into_iter()
            .map(|s| {
                let mut result = json!({
                    "id": s.id, "browser": s.browser, "name": s.name,
                    "bookmarks": !s.bookmarks.is_empty(), "history": s.history.is_some(),
                });
                if let Some(block) = third_party_preference(&s.preferences) {
                    result["blockThirdParty"] = Value::Bool(block);
                }
                result
            })
            .collect(),
    ))
}

fn clean(value: &str, limit: usize) -> String {
    let mut units = 0;
    value
        .trim()
        .chars()
        .filter(|&c| c != '\0')
        .take_while(|c| {
            units += c.len_utf16();
            units <= limit
        })
        .collect()
}
fn web(input: &str, title: &str) -> Option<(Url, String)> {
    if input.len() > 131_072 {
        return None;
    }
    let mut url = Url::parse(input).ok()?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() {
        return None;
    }
    url.set_password(None).ok()?;
    url.set_username("").ok()?;
    if url.as_str().len() > 32_768 {
        return None;
    }
    let mut title = clean(title, 1024);
    if title.is_empty() {
        title = url.host_str()?.to_owned();
    }
    Some((url, title))
}

#[derive(Deserialize)]
struct Bookmarks {
    roots: BTreeMap<String, Item>,
}
#[derive(Deserialize)]
struct Item {
    #[serde(rename = "type", default)]
    kind: String,
    #[serde(default)]
    name: String,
    url: Option<String>,
    children: Option<Vec<Item>>,
}
fn read_bookmarks(path: &Path) -> Result<Bookmarks, String> {
    let mut buf = Vec::new();
    open_source(path)
        .and_then(|f| {
            f.take(MAX_JSON + 1)
                .read_to_end(&mut buf)
                .map_err(Issue::io)
        })
        .map_err(|e| match e {
            Issue::Busy => "Файл закладок занят. Закройте исходный браузер и повторите импорт.",
            Issue::Denied => "Нет доступа к файлу закладок. Проверьте права на чтение.",
            Issue::Missing => "Файл закладок не найден. Обновите список профилей.",
            _ => "Не удалось прочитать файл закладок. Проверьте доступность диска.",
        })?;
    if buf.len() as u64 > MAX_JSON {
        return Err("Файл закладок превышает 32 МБ.".into());
    }
    serde_json::from_slice(buf.strip_prefix(b"\xef\xbb\xbf").unwrap_or(&buf))
        .map_err(|_| BAD_BOOKMARKS.into())
}
fn target_error(e: rusqlite::Error) -> String {
    match e.sqlite_error_code() {
        Some(ErrorCode::DatabaseBusy | ErrorCode::DatabaseLocked) => {
            "База Vela занята. Повторите импорт через несколько секунд."
        }
        _ => {
            "Не удалось сохранить данные в профиле Vela. Проверьте права доступа и место на диске."
        }
    }
    .into()
}
fn write_bookmarks(db: &Connection, tree: &Bookmarks) -> Result<usize, String> {
    let mut link = db.prepare("INSERT INTO bookmarks(url,title,folder,favorite,sidebar) VALUES(?1,?2,?3,0,0) ON CONFLICT(url) DO NOTHING").map_err(target_error)?;
    let mut folder = db
        .prepare("INSERT INTO folders(name) VALUES(?1) ON CONFLICT(name) DO NOTHING")
        .map_err(target_error)?;
    let mut count = 0;
    // Explicit stack preserves source order and empty user folders. Skip unused system roots.
    let mut stack: Vec<_> = tree
        .roots
        .values()
        .rev()
        .filter(|r| r.children.as_ref().is_some_and(|c| !c.is_empty()))
        .map(|r| (r, String::new()))
        .collect();
    while let Some((item, parent)) = stack.pop() {
        if let Some(children) = &item.children {
            let name = clean(&item.name, 240);
            let path = match (parent.is_empty(), name.is_empty()) {
                (_, true) => parent,
                (true, false) => name,
                _ => clean(&format!("{parent} / {name}"), 240),
            };
            if !path.is_empty() {
                folder.execute([&path]).map_err(target_error)?;
            }
            stack.extend(children.iter().rev().map(|c| (c, path.clone())));
        } else if item.kind == "url"
            && let Some((url, title)) = item.url.as_deref().and_then(|u| web(u, &item.name))
        {
            count += link
                .execute(params![url.as_str(), title, parent])
                .map_err(target_error)?;
        }
    }
    Ok(count)
}

// Snapshot only regular files which Windows already permits this user to read.
// SQLite never opens the original profile, so it cannot recover a hot journal,
// write a read mark to -shm or create sidecars in a read-only folder. Reading
// this way also works for an idle Chromium connection in exclusive SQLite mode.
type SourceResult<T> = Result<T, Issue>;
fn optional(path: &Path) -> SourceResult<Option<File>> {
    match open_source(path) {
        Ok(file) => Ok(Some(file)),
        Err(Issue::Missing) => Ok(None),
        Err(e) => Err(e),
    }
}
fn check_rollback(file: &Path) -> SourceResult<()> {
    let Some(mut journal) = optional(&file.with_file_name("History-journal"))? else {
        return Ok(());
    };
    let size = journal.metadata().map_err(Issue::io)?.len();
    if size == 0 {
        return Ok(());
    }
    // PERSIST mode leaves a zeroed header after a commit. A live or hot rollback
    // journal may refer to an external super-journal. Never attempt to replay it.
    let mut header = [0_u8; 28];
    if size < header.len() as u64 {
        return Err(Issue::Journal);
    }
    journal.read_exact(&mut header).map_err(Issue::io)?;
    if header.iter().any(|byte| *byte != 0) {
        return Err(Issue::Journal);
    }
    Ok(())
}

// Bound the copy to its initial size, then re-open the originals and compare
// bytes. Timestamps alone can be stale while Chromium has the file open.
fn copy_exact(mut source: File, target: &Path) -> SourceResult<()> {
    let size = source.metadata().map_err(Issue::io)?.len();
    let mut out = File::create_new(target).map_err(|_| Issue::Snapshot)?;
    let mut left = size;
    let mut buf = vec![0u8; 128 * 1024];
    while left > 0 {
        let n = left.min(buf.len() as u64) as usize;
        source.read_exact(&mut buf[..n]).map_err(Issue::io)?;
        out.write_all(&buf[..n]).map_err(|_| Issue::Snapshot)?;
        left -= n as u64;
    }
    if source.metadata().map_err(Issue::io)?.len() != size {
        return Err(Issue::Changed);
    }
    Ok(())
}
fn compare(mut original: File, copy: &Path) -> SourceResult<()> {
    let mut saved = File::open(copy).map_err(|_| Issue::Snapshot)?;
    let expected = saved.metadata().map_err(|_| Issue::Snapshot)?.len();
    let mut left = expected;
    if original.metadata().map_err(Issue::io)?.len() != left {
        return Err(Issue::Changed);
    }
    let mut a = vec![0u8; 128 * 1024];
    let mut b = vec![0u8; a.len()];
    while left > 0 {
        let n = left.min(a.len() as u64) as usize;
        original.read_exact(&mut a[..n]).map_err(Issue::io)?;
        saved.read_exact(&mut b[..n]).map_err(|_| Issue::Snapshot)?;
        if a[..n] != b[..n] {
            return Err(Issue::Changed);
        }
        left -= n as u64;
    }
    if original.metadata().map_err(Issue::io)?.len() != expected {
        return Err(Issue::Changed);
    }
    Ok(())
}
fn snapshot(file: &Path, dir: &Path) -> SourceResult<tempfile::TempDir> {
    let temp = tempfile::Builder::new()
        .prefix(".history-")
        .tempdir_in(dir)
        .map_err(|_| Issue::Snapshot)?;
    let saved = temp.path().join("History");
    let wal = file.with_file_name("History-wal");
    let saved_wal = temp.path().join("History-wal");
    check_rollback(file)?;
    copy_exact(open_source(file)?, &saved)?;
    let has_wal = if let Some(log) = optional(&wal)? {
        copy_exact(log, &saved_wal)?;
        true
    } else {
        false
    };
    check_rollback(file)?;
    compare(open_source(file)?, &saved)?;
    match (has_wal, optional(&wal)?) {
        (true, Some(log)) => compare(log, &saved_wal)?,
        (false, None) => (),
        _ => return Err(Issue::Changed),
    }
    check_rollback(file)?;
    Ok(temp)
}

// Ask SQLite to recover the WAL index itself. It can silently ignore damaged
// frames, so also require it to reach the last commit in this WAL generation.
// A checkpoint may leave old frames with different salts beyond the valid tail.
fn last_commit(path: &Path) -> SourceResult<Option<u64>> {
    let Some(file) = optional(path)? else {
        return Ok(None);
    };
    let len = file.metadata().map_err(|_| Issue::Snapshot)?.len();
    if len == 0 {
        return Ok(None);
    }
    let mut reader = BufReader::with_capacity(128 * 1024, file);
    let mut hdr = [0u8; 32];
    if len < 32 {
        return Err(Issue::Journal);
    }
    reader.read_exact(&mut hdr).map_err(|_| Issue::Snapshot)?;
    let word = |offset: usize| u32::from_be_bytes(hdr[offset..offset + 4].try_into().unwrap());
    let size = word(8);
    if !matches!(word(0), 0x377f0682 | 0x377f0683)
        || word(4) != 3007000
        || !(512..=65_536).contains(&size)
        || !size.is_power_of_two()
    {
        return Err(Issue::Journal);
    }
    let stride = u64::from(size) + 24;
    if !(len - 32).is_multiple_of(stride) {
        return Err(Issue::Journal);
    }
    let mut end = 0;
    let mut old_tail = false;
    for i in 1..=(len - 32) / stride {
        let mut frame = [0u8; 24];
        reader.read_exact(&mut frame).map_err(|_| Issue::Snapshot)?;
        if frame[8..16] != hdr[16..24] {
            // A stale tail is normal after a checkpoint, but a mismatched
            // frame in a committed sequence or an ambiguous first frame isn't.
            if i == 1 {
                return Err(Issue::Journal);
            }
            old_tail = true;
        } else if old_tail {
            return Err(Issue::Journal);
        } else if frame[4..8] != [0; 4] {
            end = i;
        }
        reader
            .seek_relative(i64::from(size))
            .map_err(|_| Issue::Snapshot)?;
    }
    Ok(Some(end))
}
struct History {
    // Drop the connection before the directory so Windows can delete all files.
    source: Connection,
    _temp: tempfile::TempDir,
}
fn sqlite_issue(e: rusqlite::Error) -> Issue {
    match e.sqlite_error_code() {
        Some(
            ErrorCode::CannotOpen
            | ErrorCode::SystemIoFailure
            | ErrorCode::ReadOnly
            | ErrorCode::PermissionDenied
            | ErrorCode::DiskFull,
        ) => Issue::Snapshot,
        _ => Issue::Format,
    }
}
fn read_history(file: &Path, dir: &Path) -> SourceResult<History> {
    let temp = snapshot(file, dir)?;
    let last = last_commit(&temp.path().join("History-wal"))?;
    // The local copy is writable solely so SQLite can re-create its own -shm.
    let source = Connection::open_with_flags(
        temp.path().join("History"),
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(sqlite_issue)?;
    source
        .execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA temp_store=MEMORY;")
        .map_err(sqlite_issue)?;
    if let Some(expected) = last {
        let frames: i64 = source
            .query_row("PRAGMA main.wal_checkpoint(NOOP)", [], |r| r.get(1))
            .map_err(|_| Issue::Journal)?;
        if i64::try_from(expected) != Ok(frames) {
            return Err(Issue::Journal);
        }
    }
    let valid: String = source
        .query_row("PRAGMA quick_check(1)", [], |r| r.get(0))
        .map_err(sqlite_issue)?;
    if valid != "ok" {
        return Err(Issue::Format);
    }
    for name in ["visits", "urls"] {
        let query = format!("PRAGMA main.table_list('{name}')");
        let ordinary = source
            .query_row(&query, [], |row| {
                Ok(row.get::<_, String>(1)? == name && row.get::<_, String>(2)? == "table")
            })
            .map_err(sqlite_issue)?;
        if !ordinary {
            return Err(Issue::Format);
        }
    }
    Ok(History {
        source,
        _temp: temp,
    })
}

// Source failures may fall back to bookmarks. Destination failures must abort
// the whole transaction instead of being misreported as a skipped source.
enum ImportError {
    History(Issue),
    Vela(String),
}
fn source_error(e: rusqlite::Error) -> ImportError {
    ImportError::History(sqlite_issue(e))
}
fn write_history(db: &Connection, source: &Connection) -> Result<usize, ImportError> {
    let mut select = source
        .prepare(
            "SELECT u.url, substr(COALESCE(u.title,''),1,1024), v.visit_time
        FROM visits AS v JOIN urls AS u ON u.id=v.url
        WHERE typeof(v.visit_time)='integer' AND v.visit_time >= ?1 AND typeof(u.url)='text'
        AND length(u.url) <= 32768 ORDER BY v.visit_time",
        )
        .map_err(source_error)?;
    let mut rows = select.query([WINDOWS_EPOCH_US]).map_err(source_error)?;
    let mut insert = db
        .prepare(
            "INSERT INTO visits(url,title,time,host,search)
        SELECT ?1,?2,?3,?4,?5 WHERE NOT EXISTS (SELECT 1 FROM visits WHERE time=?3 AND url=?1)",
        )
        .map_err(|e| ImportError::Vela(target_error(e)))?;
    let mut count = 0;
    while let Some(row) = rows.next().map_err(source_error)? {
        let raw: String = row.get(0).map_err(source_error)?;
        let title: String = row.get(1).map_err(source_error)?;
        let Some((url, title)) = web(&raw, &title) else {
            continue;
        };
        let us: i64 = row.get(2).map_err(source_error)?;
        let ms = (us - WINDOWS_EPOCH_US) / 1000;
        if ms > 8_640_000_000_000_000 {
            continue;
        } // Outside the JavaScript Date range.
        let search = format!("{title} {url}").to_lowercase();
        count += insert
            .execute(params![url.as_str(), title, ms, url.host_str(), search])
            .map_err(|e| ImportError::Vela(target_error(e)))?;
    }
    Ok(count)
}

pub fn import(
    root: &Path,
    dir: &str,
    profile: &str,
    bookmarks: bool,
    history: bool,
) -> Result<Value, String> {
    if !bookmarks && !history {
        return Err("Выберите закладки или историю.".into());
    }
    // Resolve afresh and compare opaque IDs. The supplied profile never forms part of a path.
    let src = sources(root, Some(profile))?
        .into_iter()
        .find(|s| s.id == profile)
        .ok_or(INVALID)?;
    if bookmarks && src.bookmarks.is_empty() {
        return Err(INVALID.into());
    }
    // Finish all potentially slow source I/O before acquiring the writer lock.
    let snapshot = history.then(|| {
        src.history
            .as_deref()
            .ok_or(Issue::Missing)
            .and_then(|file| read_history(file, Path::new(dir)))
    });
    let mut dest = Connection::open_with_flags(
        Path::new(dir).join("vela.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(target_error)?;
    dest.busy_timeout(Duration::from_secs(5))
        .map_err(target_error)?;
    dest.execute_batch("PRAGMA trusted_schema=OFF;")
        .map_err(target_error)?;
    let mut tx = dest
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(target_error)?;
    let mut links = 0;
    if bookmarks {
        for path in &src.bookmarks {
            links += write_bookmarks(&tx, &read_bookmarks(path)?)?;
        }
    }
    let status = match snapshot {
        Some(Ok(snapshot)) => {
            let changes = tx.savepoint().map_err(target_error)?;
            match write_history(&changes, &snapshot.source) {
                Ok(visits) => {
                    changes.commit().map_err(target_error)?;
                    Ok(visits)
                }
                Err(ImportError::History(reason)) => {
                    changes.finish().map_err(target_error)?;
                    Err(reason)
                }
                Err(ImportError::Vela(message)) => return Err(message),
            }
        }
        Some(Err(reason)) => Err(reason),
        None => Ok(0),
    };
    let result = match status {
        Ok(visits) => json!({"bookmarks": links, "history": visits}),
        Err(reason) if bookmarks => {
            json!({"bookmarks": links, "history": 0, "historyWarning": reason.code()})
        }
        Err(reason) => return Err(reason.message().into()),
    };
    tx.commit().map_err(target_error)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    fn profile(root: &Path, browser: usize, name: &str) -> PathBuf {
        let dir = root.join(BROWSERS[browser].2).join(name);
        fs::create_dir_all(&dir).unwrap();
        dir
    }
    fn destination(root: &Path) -> (String, Connection) {
        let dir = root.join("Vela fixture");
        fs::create_dir_all(&dir).unwrap();
        let db = Connection::open(dir.join("vela.sqlite")).unwrap();
        db.execute_batch("PRAGMA journal_mode=WAL;
            CREATE TABLE bookmarks(id INTEGER PRIMARY KEY,url TEXT NOT NULL UNIQUE,title TEXT NOT NULL,folder TEXT NOT NULL,favorite INTEGER NOT NULL,sidebar INTEGER NOT NULL);
            CREATE TABLE folders(name TEXT PRIMARY KEY);
            CREATE TABLE visits(id INTEGER PRIMARY KEY,url TEXT NOT NULL,title TEXT NOT NULL,time INTEGER NOT NULL,host TEXT NOT NULL,search TEXT NOT NULL);
            CREATE INDEX visits_by_time ON visits(time DESC, id DESC);").unwrap();
        (dir.to_str().unwrap().to_string(), db)
    }
    fn bookmarks(dir: &Path) {
        let tree = json!({"roots": {
            "bookmark_bar": {"name":"Панель", "type":"folder", "children":[
                {"name":"Пустая", "type":"folder", "children":[]},
                {"name":"Работа", "type":"folder", "children":[
                    {"type":"url", "name":"Страница", "url":"https://EXAMPLE.org"},
                    {"type":"url", "name":"Дубликат", "url":"https://example.org/"},
                    {"type":"url", "name":"Не импортировать", "url":"file:///example.txt"},
                    {"type":"url", "name":"Текст", "url":"javascript:void(0)"},
                    {"type":"url", "name":"Старая", "url":"https://existing.test/"}
                ]}
            ]}, "other":{"name":"Другие", "type":"folder", "children":[]}
        }});
        fs::write(dir.join("Bookmarks"), tree.to_string()).unwrap();
    }
    fn history(dir: &Path) -> Connection {
        let db = Connection::open(dir.join("History")).unwrap();
        db.execute_batch("CREATE TABLE urls(id INTEGER PRIMARY KEY, url TEXT NOT NULL, title TEXT);
            CREATE TABLE visits(id INTEGER PRIMARY KEY, url INTEGER NOT NULL, visit_time INTEGER NOT NULL);
            INSERT INTO urls VALUES (1,'https://example.test/path','ПРИМЕР'),(2,'chrome://settings/',NULL),(3,'http://example.net/',NULL);
            INSERT INTO visits(url,visit_time) VALUES (1,13344473601234999),(1,13344473601234998),
                (1,13344473600234000),(2,13344473600000000),(3,0),(3,13344473601234999);").unwrap();
        db
    }
    #[test]
    fn detects_known_profiles_only_and_never_returns_paths() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        assert_eq!(profiles(root).unwrap(), json!([]));
        for i in 0..4 {
            bookmarks(&profile(root, i, "Default"));
        }
        for name in [
            "Guest Profile",
            "System Profile",
            "Profile -1",
            "Profile 00",
            "Invalid",
        ] {
            bookmarks(&profile(root, 0, name));
        }
        drop(history(&profile(root, 0, "Profile 12")));
        let list = profiles(root).unwrap();
        assert_eq!(list.as_array().unwrap().len(), 5);
        assert_eq!(
            list[1],
            json!({"id":"chrome:12", "browser":"Google Chrome", "name":"Profile 12", "bookmarks":false, "history":true})
        );
        assert!(!list.to_string().contains("User Data"));
        assert!(!list.to_string().contains("Bookmarks"));
        let (dest, _) = destination(root);
        for key in [
            "../Default",
            "edge:../Default",
            "other:default",
            "chrome:012",
        ] {
            assert_eq!(import(root, &dest, key, true, false).unwrap_err(), INVALID);
        }
        for (index, id) in [
            (0, "chrome:default"),
            (2, "yandex:default"),
            (3, "edge:default"),
            (4, "brave:default"),
        ] {
            assert_eq!(list[index]["id"], id);
            let r = import(root, &dest, id, true, false).unwrap();
            assert_eq!(r["bookmarks"], if index == 0 { 2 } else { 0 });
        }
        assert_eq!(
            import(root, &dest, "chrome:12", true, false).unwrap_err(),
            INVALID
        );
        assert!(import(root, &dest, "chrome:12", false, false).is_err());
    }
    #[test]
    fn reports_only_the_regular_window_third_party_preference() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 0, "Default");
        bookmarks(&dir);
        let path = dir.join("Preferences");
        let base = profiles(root).unwrap();
        assert!(base[0].get("blockThirdParty").is_none());
        for (profile, expected) in [
            (json!({"cookie_controls_mode": 0}), false),
            (
                json!({"cookie_controls_mode": 1, "block_third_party_cookies": false}),
                true,
            ),
            (
                json!({"cookie_controls_mode": 2, "block_third_party_cookies": true}),
                false,
            ),
            (json!({"block_third_party_cookies": true}), true),
            (json!({"block_third_party_cookies": false}), false),
        ] {
            let input = json!({"profile": profile, "unrelated": {"ignored": [1, 2, 3]}});
            fs::write(&path, input.to_string()).unwrap();
            let mut result = base.clone();
            result[0]["blockThirdParty"] = json!(expected);
            assert_eq!(profiles(root).unwrap(), result);
        }
    }
    #[test]
    fn unavailable_or_invalid_preferences_leave_profile_discovery_unchanged() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 1, "Profile 5");
        bookmarks(&dir);
        let path = dir.join("Preferences");
        let base = profiles(root).unwrap();
        assert_eq!(base[0]["id"], "yandex:5");
        for input in [
            "{",
            "{}",
            r#"{"profile":{}}"#,
            r#"{"profile":{"cookie_controls_mode":9,"block_third_party_cookies":true}}"#,
            r#"{"profile":{"cookie_controls_mode":null,"block_third_party_cookies":false}}"#,
            r#"{"profile":{"cookie_controls_mode":"1"}}"#,
            r#"{"profile":{"block_third_party_cookies":1}}"#,
            r#"{"profile":{"cookie_controls_mode":1}} trailing"#,
        ] {
            fs::write(&path, input).unwrap();
            assert_eq!(profiles(root).unwrap(), base);
        }
        let mut large = br#"{"profile":{"cookie_controls_mode":1}}"#.to_vec();
        large.resize(MAX_PREFERENCES as usize + 1, b' ');
        fs::write(&path, large).unwrap();
        assert_eq!(profiles(root).unwrap(), base);
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert_eq!(profiles(root).unwrap(), base);
    }
    #[test]
    fn nested_folders_and_timestamped_visits_are_atomic_and_repeatable() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 1, "Profile 2");
        bookmarks(&dir);
        let account = json!({"roots":{"other":{"name":"Другие","children":[{"type":"url","url":"https://account.test/"}]}}});
        fs::write(dir.join("AccountBookmarks"), account.to_string()).unwrap();
        drop(history(&dir));
        let original = fs::read(dir.join("History")).unwrap();
        let (dest, db) = destination(root);
        db.execute(
            "INSERT INTO bookmarks VALUES (1,'https://existing.test/','Моя','',1,1)",
            [],
        )
        .unwrap();
        assert_eq!(
            import(root, &dest, "yandex:2", true, true).unwrap(),
            json!({"bookmarks":2,"history":3})
        );
        assert_eq!(
            import(root, &dest, "yandex:2", true, true).unwrap(),
            json!({"bookmarks":0,"history":0})
        );
        assert_eq!(fs::read(dir.join("History")).unwrap(), original);
        let (title, folder): (String, String) = db
            .query_row(
                "SELECT title,folder FROM bookmarks WHERE url='https://example.org/'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .unwrap();
        assert_eq!(
            (title.as_str(), folder.as_str()),
            ("Страница", "Панель / Работа")
        );
        let n: i64 = db
            .query_row(
                "SELECT count(*) FROM folders WHERE name='Панель / Пустая'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1);
        let n: i64 = db
            .query_row(
                "SELECT count(*) FROM bookmarks WHERE title='Моя' AND favorite=1 AND sidebar=1",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 1);
        let visits: Vec<i64> = db.prepare("SELECT time FROM visits WHERE host='example.test' AND search='пример https://example.test/path' ORDER BY time").unwrap()
            .query_map([], |r|r.get(0)).unwrap().collect::<Result<_,_>>().unwrap();
        assert_eq!(visits, [1_700_000_000_234, 1_700_000_001_234]);
    }
    fn assert_clean(dir: &str) {
        assert!(!fs::read_dir(dir).unwrap().any(|e| {
            e.unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".history-")
        }));
    }
    #[test]
    fn reads_idle_exclusive_chrome_and_read_only_yandex_without_changing_source() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let (dest, _) = destination(root);
        let dir = profile(root, 0, "Default");
        let db = history(&dir);
        db.execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE;")
            .unwrap();
        let before = fs::read(dir.join("History")).unwrap();
        assert_eq!(
            import(root, &dest, "chrome:default", false, true).unwrap(),
            json!({"bookmarks":0,"history":3})
        );
        assert_eq!(before, fs::read(dir.join("History")).unwrap());
        db.execute_batch("ROLLBACK").unwrap();
        let dir = profile(root, 1, "Default");
        drop(history(&dir));
        let path = dir.join("History");
        let permissions = fs::metadata(&path).unwrap().permissions();
        let mut readonly = permissions.clone();
        readonly.set_readonly(true);
        fs::set_permissions(&path, readonly).unwrap();
        let result = import(root, &dest, "yandex:default", false, true);
        let still_readonly = fs::metadata(&path).unwrap().permissions().readonly();
        fs::set_permissions(&path, permissions).unwrap();
        assert!(still_readonly);
        assert_eq!(result.unwrap(), json!({"bookmarks":0,"history":0}));
        assert_clean(&dest);
    }
    #[test]
    fn imports_committed_wal_without_copying_or_updating_the_source_index() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 1, "Profile 4");
        let source = history(&dir);
        source
            .execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
            INSERT INTO visits(url,visit_time) VALUES(1,13344473611234000);
            BEGIN IMMEDIATE; INSERT INTO visits(url,visit_time) VALUES(1,13344473612234000);",
            )
            .unwrap();
        let copy = profile(root, 0, "Default");
        let files = ["History", "History-wal"];
        let shm = dir.join("History-shm");
        let modified = fs::metadata(&shm).unwrap().modified().unwrap();
        let before = files.map(|name| fs::read(dir.join(name)).unwrap());
        for name in &files {
            fs::copy(dir.join(name), copy.join(name)).unwrap();
        }
        let (dest, db) = destination(root);
        assert_eq!(
            import(root, &dest, "yandex:4", false, true).unwrap(),
            json!({"bookmarks":0,"history":4})
        );
        assert_eq!(before, files.map(|name| fs::read(dir.join(name)).unwrap()));
        assert_eq!(modified, fs::metadata(shm).unwrap().modified().unwrap());
        assert_eq!(
            db.query_row("SELECT MAX(time) FROM visits", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            1_700_000_011_234
        );
        db.execute_batch("DELETE FROM visits").unwrap();
        assert_eq!(
            import(root, &dest, "chrome:default", false, true).unwrap(),
            json!({"bookmarks":0,"history":4})
        );
        assert!(!copy.join("History-shm").exists());
        let mut wal = fs::read(copy.join("History-wal")).unwrap();
        *wal.last_mut().unwrap() ^= 1;
        fs::write(copy.join("History-wal"), &wal).unwrap();
        assert_eq!(
            import(root, &dest, "chrome:default", false, true).unwrap_err(),
            Issue::Journal.message()
        );
        wal.pop();
        fs::write(copy.join("History-wal"), &wal).unwrap();
        assert_eq!(
            import(root, &dest, "chrome:default", false, true).unwrap_err(),
            Issue::Journal.message()
        );
        assert_clean(&dest);
    }
    #[test]
    fn handles_wal_reset_after_checkpoint_and_rejects_unstable_copies() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 1, "Profile 5");
        let source = history(&dir);
        source
            .execute_batch(
                "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
            INSERT INTO visits(url,visit_time) VALUES(1,13344473611234000);
            INSERT INTO visits(url,visit_time) VALUES(1,13344473612234000);
            PRAGMA wal_checkpoint(RESTART);
            INSERT INTO visits(url,visit_time) VALUES(1,13344473613234000);",
            )
            .unwrap();
        let (dest, _) = destination(root);
        assert_eq!(
            import(root, &dest, "yandex:5", false, true).unwrap(),
            json!({"bookmarks":0,"history":6})
        );
        let wal = dir.join("History-wal");
        let copied = root.join("test-wal");
        copy_exact(open_source(&wal).unwrap(), &copied).unwrap();
        source
            .execute_batch("INSERT INTO visits(url,visit_time) VALUES(1,13344473614234000);")
            .unwrap();
        assert_eq!(
            compare(open_source(&wal).unwrap(), &copied),
            Err(Issue::Changed)
        );
        assert_clean(&dest);
    }
    #[test]
    fn rollback_journal_only_blocks_history_and_allows_idempotent_retry() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 2, "Default");
        bookmarks(&dir);
        let source = history(&dir);
        let (dest, db) = destination(root);
        source
            .execute_batch("PRAGMA journal_mode=PERSIST; BEGIN EXCLUSIVE; DELETE FROM visits;")
            .unwrap();
        let journal = dir.join("History-journal");
        let before = fs::read(&journal).unwrap();
        assert_eq!(
            import(root, &dest, "edge:default", true, true).unwrap(),
            json!({"bookmarks":2,"history":0,"historyWarning":"journal"})
        );
        assert_eq!(
            import(root, &dest, "edge:default", false, true).unwrap_err(),
            Issue::Journal.message()
        );
        assert_eq!(before, fs::read(&journal).unwrap());
        assert_eq!(
            db.query_row("SELECT count(*) FROM visits", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        source.execute_batch("ROLLBACK;").unwrap();
        drop(source);
        assert_eq!(
            import(root, &dest, "edge:default", true, true).unwrap(),
            json!({"bookmarks":0,"history":3})
        );
        assert_clean(&dest);
    }
    #[test]
    fn malformed_missing_or_denied_history_preserves_bookmarks() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 2, "Default");
        bookmarks(&dir);
        let source = history(&dir);
        let (dest, db) = destination(root);
        source.execute_batch("DROP TABLE visits").unwrap();
        drop(source);
        assert_eq!(
            import(root, &dest, "edge:default", false, true).unwrap_err(),
            BAD_HISTORY
        );
        assert_eq!(
            import(root, &dest, "edge:default", true, true).unwrap(),
            json!({"bookmarks":2,"history":0,"historyWarning":"format"})
        );
        fs::create_dir(dir.join("History-wal")).unwrap();
        assert_eq!(
            import(root, &dest, "edge:default", true, true).unwrap(),
            json!({"bookmarks":0,"history":0,"historyWarning":"denied"})
        );
        fs::remove_file(dir.join("History")).unwrap();
        assert_eq!(
            import(root, &dest, "edge:default", true, true).unwrap(),
            json!({"bookmarks":0,"history":0,"historyWarning":"missing"})
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM bookmarks", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        fs::write(dir.join("Bookmarks"), b"{").unwrap();
        assert_eq!(
            import(root, &dest, "edge:default", true, false).unwrap_err(),
            BAD_BOOKMARKS
        );
        assert_clean(&dest);
    }
    #[cfg(windows)]
    #[test]
    fn windows_share_denial_never_bypassed() {
        use std::os::windows::fs::OpenOptionsExt;
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 0, "Default");
        bookmarks(&dir);
        drop(history(&dir));
        let (dest, _) = destination(root);
        let _lock = File::options()
            .read(true)
            .share_mode(0)
            .open(dir.join("History"))
            .unwrap();
        assert_eq!(
            import(root, &dest, "chrome:default", true, true).unwrap(),
            json!({"bookmarks":2,"history":0,"historyWarning":"busy"})
        );
        assert_eq!(
            import(root, &dest, "chrome:default", false, true).unwrap_err(),
            Issue::Busy.message()
        );
        assert_clean(&dest);
    }
    #[test]
    fn malformed_late_row_rolls_back_only_history_but_destination_errors_abort_everything() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 0, "Default");
        bookmarks(&dir);
        let source = history(&dir);
        source
            .execute_batch(
                "UPDATE urls SET title=cast(x'ff' AS text) WHERE id=3;
        INSERT INTO visits(url,visit_time) VALUES(3,13344474001234000);",
            )
            .unwrap();
        let (dest, db) = destination(root);
        assert_eq!(
            import(root, &dest, "chrome:default", true, true).unwrap(),
            json!({"bookmarks":2,"history":0,"historyWarning":"format"})
        );
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM visits", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            0
        );
        db.execute_batch("DELETE FROM bookmarks; DELETE FROM folders; DROP TABLE visits;")
            .unwrap();
        assert!(
            import(root, &dest, "chrome:default", true, true)
                .unwrap_err()
                .contains("Vela")
        );
        assert_eq!(
            db.query_row(
                "SELECT (SELECT count(*) FROM bookmarks) + (SELECT count(*) FROM folders)",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
        assert_clean(&dest);
    }
    #[test]
    fn only_selected_data_is_read_and_web_addresses_are_normalized() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 3, "Default");
        fs::write(dir.join("Bookmarks"), b"{").unwrap();
        drop(history(&dir));
        let (dest, _) = destination(root);
        assert_eq!(
            import(root, &dest, "brave:default", false, true).unwrap(),
            json!({"bookmarks":0,"history":3})
        );
        assert_eq!(
            web("https://a:b@example.com/", "").unwrap().0.as_str(),
            "https://example.com/"
        );
        assert!(web("data:text/plain,abc", "").is_none());
        assert_eq!(clean("Тест💡", 5), "Тест");
    }
}

//! Local Chromium data import. The renderer receives opaque IDs, never file paths.
use rusqlite::{Connection, ErrorCode, OpenFlags, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs::{self, File, Metadata};
use std::io::{ErrorKind, Read};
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
const WINDOWS_EPOCH_US: i64 = 11_644_473_600_000_000;
const BUSY: &str = "Профиль недоступен. Полностью закройте исходный браузер и повторите импорт.";
const INVALID: &str = "Профиль не найден или изменился. Обновите список профилей.";
const BAD_BOOKMARKS: &str = "Не удалось прочитать формат закладок исходного браузера.";
const BAD_HISTORY: &str = "История повреждена или имеет неподдерживаемый формат.";

struct Source {
    id: String,
    browser: &'static str,
    name: String,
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
fn sources(root: &Path) -> Result<Vec<Source>, String> {
    if !root.is_absolute() || !regular(root, true) {
        return Err(INVALID.into());
    }
    let mut found = Vec::new();
    'browser: for &(key, browser, relative) in BROWSERS {
        let mut base = root.to_path_buf();
        for part in relative.split('/') {
            base.push(part);
            if !regular(&base, true) {
                continue 'browser;
            }
        }
        let mut children = Vec::new();
        for entry in fs::read_dir(base).map_err(|_| BUSY)? {
            let entry = entry.map_err(|_| BUSY)?;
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
            let history = regular(&history, false).then_some(history);
            if !bookmarks.is_empty() || history.is_some() {
                let suffix = number.map_or_else(|| "default".into(), |n| n.to_string());
                children.push((
                    number,
                    Source {
                        id: format!("{key}:{suffix}"),
                        browser,
                        name,
                        bookmarks,
                        history,
                    },
                ));
            }
        }
        children.sort_by_key(|(number, _)| *number);
        found.extend(children.into_iter().map(|(_, src)| src));
    }
    Ok(found)
}

pub fn profiles(root: &Path) -> Result<Value, String> {
    Ok(Value::Array(
        sources(root)?
            .into_iter()
            .map(|s| {
                json!({
                    "id": s.id, "browser": s.browser, "name": s.name,
                    "bookmarks": !s.bookmarks.is_empty(), "history": s.history.is_some(),
                })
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
    File::open(path)
        .and_then(|f| f.take(MAX_JSON + 1).read_to_end(&mut buf))
        .map_err(|_| BUSY)?;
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
        } else if item.kind == "url" {
            if let Some((url, title)) = item.url.as_deref().and_then(|u| web(u, &item.name)) {
                count += link
                    .execute(params![url.as_str(), title, parent])
                    .map_err(target_error)?;
            }
        }
    }
    Ok(count)
}

fn source_error(e: rusqlite::Error) -> String {
    match e.sqlite_error_code() {
        Some(
            ErrorCode::DatabaseBusy
            | ErrorCode::DatabaseLocked
            | ErrorCode::CannotOpen
            | ErrorCode::SystemIoFailure
            | ErrorCode::ReadOnly
            | ErrorCode::PermissionDenied,
        ) => BUSY,
        _ => BAD_HISTORY,
    }
    .into()
}
fn write_history(db: &Connection, file: &Path) -> Result<usize, String> {
    // SQLite can consult adjacent journals. Don't follow links through these names either.
    for name in ["History-wal", "History-shm", "History-journal"] {
        match fs::symlink_metadata(file.with_file_name(name)) {
            Ok(m) if m.is_file() && plain(&m) => (),
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            _ => return Err(BUSY.into()),
        }
    }
    let source = Connection::open_with_flags(
        file,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(source_error)?;
    source
        .busy_timeout(Duration::from_millis(750))
        .map_err(source_error)?;
    source
        .execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY;")
        .map_err(source_error)?;
    // Only the two ordinary tables used by Chromium. No URLs are opened or sent over the network.
    let tables: i64 = source.query_row("SELECT count(*) FROM sqlite_schema WHERE type='table' AND name IN ('visits','urls') AND sql NOT LIKE 'CREATE VIRTUAL%'", [], |row| row.get(0)).map_err(source_error)?;
    if tables != 2 {
        return Err(BAD_HISTORY.into());
    }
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
        .map_err(target_error)?;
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
            .map_err(target_error)?;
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
    let src = sources(root)?
        .into_iter()
        .find(|s| s.id == profile)
        .ok_or(INVALID)?;
    if (bookmarks && src.bookmarks.is_empty()) || (history && src.history.is_none()) {
        return Err(INVALID.into());
    }
    let mut dest = Connection::open_with_flags(
        Path::new(dir).join("vela.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .map_err(target_error)?;
    dest.busy_timeout(Duration::from_secs(5))
        .map_err(target_error)?;
    dest.execute_batch("PRAGMA trusted_schema=OFF;")
        .map_err(target_error)?;
    let tx = dest
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(target_error)?;
    let mut links = 0;
    if bookmarks {
        for path in &src.bookmarks {
            links += write_bookmarks(&tx, &read_bookmarks(path)?)?;
        }
    }
    let visits = if history {
        write_history(&tx, src.history.as_deref().ok_or(INVALID)?)?
    } else {
        0
    };
    tx.commit().map_err(target_error)?;
    Ok(json!({"bookmarks": links, "history": visits}))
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
    #[test]
    fn locked_or_malformed_source_leaves_no_partial_import() {
        let tmp = tempdir().unwrap();
        let root = tmp.path();
        let dir = profile(root, 2, "Default");
        bookmarks(&dir);
        let source = history(&dir);
        let (dest, db) = destination(root);
        source.execute_batch("BEGIN EXCLUSIVE").unwrap();
        assert_eq!(
            import(root, &dest, "edge:default", true, true).unwrap_err(),
            BUSY
        );
        source.execute_batch("ROLLBACK; DROP TABLE visits").unwrap();
        assert_eq!(
            import(root, &dest, "edge:default", true, true).unwrap_err(),
            BAD_HISTORY
        );
        let n: i64 = db
            .query_row(
                "SELECT (SELECT count(*) FROM folders) + (SELECT count(*) FROM bookmarks)",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, 0);
        assert_eq!(
            import(root, &dest, "edge:default", true, false).unwrap()["bookmarks"],
            2
        );
        fs::write(dir.join("Bookmarks"), b"{").unwrap();
        assert_eq!(
            import(root, &dest, "edge:default", true, false).unwrap_err(),
            BAD_BOOKMARKS
        );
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

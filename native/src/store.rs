//! SQLite schema is shared with the Vela 1.0 profiles and the browser importer.
//! The UI never supplies SQL. Every operation below binds values to a fixed query.
use html5gum::{Token, Tokenizer};
use rusqlite::{Connection, OptionalExtension, Params, Row, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{BufWriter, Read, Write},
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use url::Url;

type ResultOf<T> = Result<T, Box<dyn std::error::Error>>;

const HISTORY_LIMIT: usize = 300;
const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;

const SCHEMA: &str = "
    PRAGMA busy_timeout=3000;
    PRAGMA trusted_schema=OFF;
    PRAGMA secure_delete=ON;
    PRAGMA temp_store=MEMORY;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS visits(id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL, title TEXT NOT NULL,
        time INTEGER NOT NULL, host TEXT NOT NULL, search TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS visits_by_host ON visits(host, id);
    CREATE INDEX IF NOT EXISTS visits_by_time ON visits(time DESC, id DESC);
    CREATE TABLE IF NOT EXISTS bookmarks(id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL, folder TEXT NOT NULL, favorite INTEGER NOT NULL, sidebar INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS folders(name TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, time INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS recent(n INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, tab TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS downloads(id TEXT PRIMARY KEY, name TEXT, path TEXT, state TEXT,
        received INTEGER, total INTEGER, time INTEGER);
    CREATE TABLE IF NOT EXISTS permissions(origin TEXT NOT NULL, permission TEXT NOT NULL,
        allow INTEGER NOT NULL, PRIMARY KEY(origin, permission));
    UPDATE downloads SET state='interrupted' WHERE state IN ('paused','progressing');";

const SEED: [(&str, &str, bool); 6] = [
    ("YouTube", "https://www.youtube.com/", true),
    ("GitHub", "https://github.com/", true),
    ("Google", "https://www.google.com/", false),
    ("Telegram", "https://web.telegram.org/", true),
    ("Wikipedia", "https://www.wikipedia.org/", false),
    ("Reddit", "https://www.reddit.com/", false),
];

#[derive(Deserialize)]
struct Bookmark {
    id: Option<i64>,
    url: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    folder: String,
    #[serde(default)]
    favorite: bool,
    #[serde(default)]
    sidebar: bool,
}

#[derive(Deserialize)]
struct Download {
    id: String,
    name: String,
    path: String,
    state: String,
    received: i64,
    total: i64,
    time: i64,
}

fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn string(value: &Value) -> ResultOf<&str> {
    value.as_str().ok_or_else(|| "Ожидалась строка.".into())
}

fn id(value: &Value) -> ResultOf<i64> {
    value
        .as_i64()
        .ok_or_else(|| "Некорректный идентификатор.".into())
}

// HTML inputs and the renderer use UTF-16 lengths. Never split a surrogate pair.
fn clean(input: &str, max: usize) -> String {
    let mut remaining = max;
    input
        .replace('\0', "")
        .trim()
        .chars()
        .take_while(|c| match remaining.checked_sub(c.len_utf16()) {
            Some(n) => {
                remaining = n;
                true
            }
            None => false,
        })
        .collect()
}

fn web_url(input: &str) -> Option<Url> {
    let mut url = Url::parse(input).ok()?;
    if !matches!(url.scheme(), "http" | "https") || !url.has_host() || url.as_str().len() > 32768 {
        return None;
    }
    url.set_password(None).ok()?;
    url.set_username("").ok()?;
    Some(url)
}

fn label(title: &str, url: &Url) -> String {
    let title = clean(title, 1024);
    if title.is_empty() {
        url.host_str().unwrap_or_default().into()
    } else {
        title
    }
}

fn folder_name(input: &str) -> ResultOf<String> {
    if input.encode_utf16().count() > 240 {
        return Err("Имя папки не должно превышать 240 символов.".into());
    }
    let name = clean(input, 240);
    if name.is_empty() {
        return Err("Укажите имя папки.".into());
    }
    Ok(name)
}

// Vela 1.0 used UTF-16 slicing. A clipped title could leave a single escaped
// surrogate in a session, which would otherwise hide every other tab at restore.
fn stored_json(s: &str) -> Option<Value> {
    serde_json::from_str(s).ok().or_else(|| {
        let escaped = regex::Regex::new(r"\\\\|\\u[Dd][89aAbB][0-9a-fA-F]{2}\\u[Dd][c-fC-F][0-9a-fA-F]{2}|\\u[Dd][8-9a-fA-F][0-9a-fA-F]{2}").ok()?;
        let repaired = escaped.replace_all(s, |m: &regex::Captures| {
            if m[0].len() == 6 { "�".to_owned() } else { m[0].to_owned() }
        });
        serde_json::from_str(&repaired).ok()
    })
}

fn read_meta(db: &Connection, key: &str) -> rusqlite::Result<Value> {
    let encoded = db
        .query_row("SELECT value FROM meta WHERE key=?", [key], |r| {
            r.get::<_, String>(0)
        })
        .optional()?;
    Ok(encoded.and_then(|v| stored_json(&v)).unwrap_or_default())
}

fn write_meta(db: &Connection, key: &str, value: &Value) -> rusqlite::Result<()> {
    db.execute(
        "INSERT OR REPLACE INTO meta VALUES(?,?)",
        params![key, value.to_string()],
    )?;
    Ok(())
}

fn rows(
    db: &Connection,
    sql: &str,
    args: impl Params,
    mapper: fn(&Row<'_>) -> rusqlite::Result<Value>,
) -> rusqlite::Result<Value> {
    let mut stmt = db.prepare_cached(sql)?;
    let items = stmt
        .query_map(args, mapper)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Value::Array(items))
}

fn visit_row(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, i64>(0)?, "url": row.get::<_, String>(1)?,
        "title": row.get::<_, String>(2)?, "time": row.get::<_, i64>(3)?,
    }))
}

fn download_row(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": row.get::<_, String>("id")?, "name": row.get::<_, String>("name")?,
        "path": row.get::<_, String>("path")?, "state": row.get::<_, String>("state")?,
        "received": row.get::<_, i64>("received")?, "total": row.get::<_, i64>("total")?,
        "time": row.get::<_, i64>("time")?,
    }))
}

pub struct Store {
    db: Connection,
    private: bool,
    // data_version changes when the background importer commits on a different connection.
    frequent: Option<(i64, Value)>,
}

impl Store {
    pub fn open(dir: &str, private: bool) -> Result<Self, String> {
        Self::initialize(dir, private).map_err(|err| err.to_string())
    }

    fn initialize(dir: &str, private: bool) -> ResultOf<Self> {
        let mut db = if private {
            Connection::open_in_memory()?
        } else {
            fs::create_dir_all(dir)?;
            Connection::open(Path::new(dir).join("vela.sqlite"))?
        };
        db.execute_batch(SCHEMA)?;
        if !private && read_meta(&db, "initialized")? != true {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            for (title, url, sidebar) in SEED {
                tx.execute("INSERT OR IGNORE INTO bookmarks(url,title,folder,favorite,sidebar) VALUES(?,?,'',1,?)", params![url, title, sidebar])?;
            }
            write_meta(&tx, "initialized", &Value::Bool(true))?;
            tx.commit()?;
        }
        Ok(Self {
            db,
            private,
            frequent: None,
        })
    }

    pub fn call(&mut self, name: &str, arg: Value) -> Result<Value, String> {
        self.run(name, arg).map_err(|err| err.to_string())
    }

    fn run(&mut self, name: &str, arg: Value) -> ResultOf<Value> {
        let db = &mut self.db;
        match name {
            "settings" => return Ok(read_meta(db, "prefs")?),
            "set" if arg.is_object() => write_meta(db, "prefs", &arg)?,
            "saveSession" if arg.is_array() => {
                if !self.private {
                    write_meta(db, "windows", &arg)?;
                }
            }
            "session" => {
                let windows = read_meta(db, "windows")?;
                return Ok(if !self.private && windows.is_array() {
                    windows
                } else {
                    json!([])
                });
            }
            "visit" => {
                if !self.private
                    && let Some(url) = web_url(string(&arg["url"])?)
                {
                    let title = label(arg["title"].as_str().unwrap_or_default(), &url);
                    let search = format!("{title} {url}").to_lowercase();
                    db.prepare_cached(
                        "INSERT INTO visits(url,title,time,host,search) VALUES(?,?,?,?,?)",
                    )?
                    .execute(params![
                        url.as_str(),
                        title,
                        arg["time"].as_i64().unwrap_or_else(now),
                        url.host_str(),
                        search
                    ])?;
                    self.frequent = None;
                }
            }
            "forget" => {
                self.forget_many(&json!([arg]))?;
            }
            "forgetMany" => return Ok(json!(self.forget_many(&arg)?)),
            "clearHistory" => {
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                tx.execute_batch(
                    "DELETE FROM visits; DELETE FROM recent; DELETE FROM meta WHERE key='windows';",
                )?;
                tx.commit()?;
                self.frequent = None;
                db.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
            }
            "invalidate" => self.frequent = None,
            "addClosed" => self.add_closed(arg)?,
            "takeClosed" => return self.take_closed(arg.as_str()),
            "bookmark" => self.bookmark(serde_json::from_value(arg)?)?,
            "bookmarkTabs" => return Ok(json!(self.bookmark_tabs(&arg)?)),
            "removeBookmark" => {
                db.execute("DELETE FROM bookmarks WHERE id=?", [id(&arg)?])?;
            }
            "addFolder" => {
                let name = folder_name(string(&arg)?)?;
                db.execute("INSERT OR IGNORE INTO folders(name) VALUES(?)", [name])?;
            }
            "removeFolder" => {
                let folder = string(&arg)?;
                let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
                tx.execute("UPDATE bookmarks SET folder='' WHERE folder=?", [folder])?;
                tx.execute("DELETE FROM folders WHERE name=?", [folder])?;
                tx.commit()?;
            }
            "importHtml" => return Ok(json!(import_html(db, string(&arg)?)?)),
            "exportHtml" => export_html(db, string(&arg)?)?,
            "note" => {
                let text = string(&arg["text"])?;
                if text.trim().is_empty() {
                    return Err("Введите текст заметки.".into());
                }
                if text.encode_utf16().count() > 200000 {
                    return Err("Для одной заметки доступно 200 000 символов.".into());
                }
                if let Some(id) = arg["id"].as_i64() {
                    db.execute(
                        "UPDATE notes SET text=?,time=? WHERE id=?",
                        params![text, now(), id],
                    )?;
                } else {
                    db.execute(
                        "INSERT INTO notes(text,time) VALUES(?,?)",
                        params![text, now()],
                    )?;
                }
            }
            "removeNote" => {
                db.execute("DELETE FROM notes WHERE id=?", [id(&arg)?])?;
            }
            "recordDownload" => {
                let d: Download = serde_json::from_value(arg)?;
                db.prepare_cached("INSERT OR REPLACE INTO downloads(id,name,path,state,received,total,time) VALUES(?,?,?,?,?,?,?)")?
                    .execute(params![d.id, d.name, d.path, d.state, d.received, d.total, d.time])?;
            }
            "getDownload" => {
                return Ok(db
                    .query_row(
                        "SELECT * FROM downloads WHERE id=?",
                        [string(&arg)?],
                        download_row,
                    )
                    .optional()?
                    .unwrap_or_default());
            }
            "removeDownload" => {
                db.execute("DELETE FROM downloads WHERE id=?", [string(&arg)?])?;
            }
            "clearDownloads" => {
                db.execute(
                    "DELETE FROM downloads WHERE state NOT IN ('progressing','paused')",
                    [],
                )?;
            }
            "decision" => {
                let decision = db
                    .prepare_cached(
                        "SELECT allow FROM permissions WHERE origin=? AND permission=?",
                    )?
                    .query_row(
                        [string(&arg["origin"])?, string(&arg["permission"])?],
                        |r| r.get::<_, bool>(0),
                    )
                    .optional()?;
                return Ok(json!(decision));
            }
            "setDecision" => {
                let origin = string(&arg["origin"])?;
                let permission = string(&arg["permission"])?;
                if let Some(allow) = arg["allow"].as_bool() {
                    db.execute(
                        "INSERT OR REPLACE INTO permissions(origin,permission,allow) VALUES(?,?,?)",
                        params![origin, permission, allow],
                    )?;
                } else {
                    db.execute(
                        "DELETE FROM permissions WHERE origin=? AND permission=?",
                        [origin, permission],
                    )?;
                }
            }
            "clearPermissions" => {
                db.execute("DELETE FROM permissions", [])?;
            }
            "history" => return Ok(self.history(arg.as_str().unwrap_or_default())?),
            "historyForHost" => {
                let input = string(&arg)?.trim();
                if input.is_empty() || input.len() > 32768 {
                    return Err("Некорректное имя сайта.".into());
                }
                // This is the same serialization as URL.hostname, with no port.
                let host = url::Host::parse(input).map_err(|_| "Некорректное имя сайта.")?;
                return Ok(rows(
                    db,
                    "SELECT id,url,title,time FROM visits WHERE host=? ORDER BY time DESC,id DESC LIMIT ?",
                    params![host.to_string(), HISTORY_LIMIT as i64],
                    visit_row,
                )?);
            }
            "downloads" => return Ok(self.downloads()?),
            "data" => return self.data(arg.as_str().unwrap_or_default()),
            _ => return Err("Неизвестная операция хранилища или неверные данные.".into()),
        }
        Ok(Value::Null)
    }

    fn add_closed(&mut self, mut tab: Value) -> ResultOf<()> {
        if self.private {
            return Ok(());
        }
        if tab["internal"] == "settings" {
            tab["url"] = json!("");
        } else if let Some(url) = tab["url"].as_str().and_then(web_url) {
            tab["url"] = json!(url.as_str());
        } else {
            return Ok(());
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT OR REPLACE INTO recent(id,tab) VALUES(?,?)",
            params![string(&tab["id"])?, tab.to_string()],
        )?;
        tx.execute(
            "DELETE FROM recent WHERE n NOT IN (SELECT n FROM recent ORDER BY n DESC LIMIT 30)",
            [],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn take_closed(&mut self, id: Option<&str>) -> ResultOf<Value> {
        let tab = self.db.query_row("DELETE FROM recent WHERE n=(SELECT n FROM recent WHERE ?1 IS NULL OR id=?1 ORDER BY n DESC LIMIT 1) RETURNING tab", [id], |r| r.get::<_,String>(0)).optional()?;
        Ok(tab.and_then(|s| stored_json(&s)).unwrap_or_default())
    }

    fn bookmark(&mut self, item: Bookmark) -> ResultOf<()> {
        let url = web_url(&item.url).ok_or("Закладка должна содержать адрес HTTP или HTTPS.")?;
        let title = label(&item.title, &url);
        let folder = clean(&item.folder, 240);
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if !folder.is_empty() {
            tx.execute("INSERT OR IGNORE INTO folders(name) VALUES(?)", [&folder])?;
        }
        if let Some(id) = item.id {
            if tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM bookmarks WHERE url=? AND id<>?)",
                params![url.as_str(), id],
                |r| r.get::<_, bool>(0),
            )? {
                return Err("Этот адрес уже есть в закладках.".into());
            }
            let updated = tx.execute(
                "UPDATE bookmarks SET url=?,title=?,folder=?,favorite=?,sidebar=? WHERE id=?",
                params![url.as_str(), title, folder, item.favorite, item.sidebar, id],
            )?;
            if updated == 0 {
                return Err("Закладка уже удалена.".into());
            }
        } else {
            tx.execute(
                "INSERT INTO bookmarks(url,title,folder,favorite,sidebar) VALUES(?,?,?,?,?)
                ON CONFLICT(url) DO UPDATE SET title=excluded.title, folder=excluded.folder,
                    favorite=excluded.favorite, sidebar=excluded.sidebar",
                params![url.as_str(), title, folder, item.favorite, item.sidebar],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    fn bookmark_tabs(&mut self, arg: &Value) -> ResultOf<usize> {
        let folder = folder_name(string(&arg["folder"])?)?;
        let tabs = arg["tabs"]
            .as_array()
            .ok_or("Некорректный список вкладок.")?;
        if tabs.is_empty() {
            return Ok(0);
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut added = 0;
        {
            // A duplicate must leave the original bookmark and its folder intact.
            let mut insert = tx.prepare(
                "INSERT INTO bookmarks(url,title,folder,favorite,sidebar)
                 SELECT ?1,?2,?3,0,0 WHERE NOT EXISTS (SELECT 1 FROM bookmarks WHERE url=?1)",
            )?;
            for tab in tabs {
                let Some(url) = web_url(string(&tab["url"])?) else {
                    continue;
                };
                let title = label(string(&tab["title"])?, &url);
                added += insert.execute(params![url.as_str(), title, folder])?;
            }
        }
        if added > 0 {
            tx.execute(
                "INSERT INTO folders(name) VALUES(?) ON CONFLICT(name) DO NOTHING",
                [folder],
            )?;
        }
        tx.commit()?;
        Ok(added)
    }

    fn forget_many(&mut self, arg: &Value) -> ResultOf<usize> {
        let ids = arg
            .as_array()
            .filter(|ids| ids.len() <= HISTORY_LIMIT)
            .ok_or("Некорректный список посещений.")?;
        if ids.is_empty() {
            return Ok(0);
        }
        if !ids
            .iter()
            .all(|v| matches!(v.as_i64(), Some(1..=MAX_SAFE_INTEGER)))
        {
            return Err("Некорректный идентификатор посещения.".into());
        }
        // Use Vela's AUTOINCREMENT visit IDs, even for imported records. IN handles
        // repeated and missing IDs without matching other visits to the same URL.
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let deleted = tx.execute(
            "DELETE FROM visits WHERE id IN (SELECT value FROM json_each(?1))",
            [arg.to_string()],
        )?;
        tx.commit()?;
        if deleted > 0 {
            self.frequent = None;
        }
        Ok(deleted)
    }

    fn history(&self, query: &str) -> rusqlite::Result<Value> {
        let filter = clean(query, 1024).to_lowercase();
        if filter.is_empty() {
            rows(
                &self.db,
                "SELECT id,url,title,time FROM visits ORDER BY time DESC,id DESC LIMIT ?",
                [HISTORY_LIMIT as i64],
                visit_row,
            )
        } else {
            rows(
                &self.db,
                "SELECT id,url,title,time FROM visits WHERE instr(search,?)>0 ORDER BY time DESC,id DESC LIMIT ?",
                params![filter, HISTORY_LIMIT as i64],
                visit_row,
            )
        }
    }

    fn downloads(&self) -> rusqlite::Result<Value> {
        rows(
            &self.db,
            "SELECT * FROM downloads ORDER BY time DESC,rowid DESC",
            [],
            download_row,
        )
    }

    fn frequent(&mut self) -> rusqlite::Result<Value> {
        let version = self
            .db
            .query_row("PRAGMA data_version", [], |r| r.get::<_, i64>(0))?;
        if let Some((cached_at, items)) = &self.frequent
            && *cached_at == version
        {
            return Ok(items.clone());
        }
        // Importing older visits must not displace a more recent URL for the same host.
        let items = rows(&self.db, "WITH hits AS (
            SELECT host, count(*) AS visits_count, max(time) AS last_time, max(id) AS last_id FROM visits
            GROUP BY host ORDER BY visits_count DESC,last_time DESC,last_id DESC LIMIT 6
        ) SELECT v.id,v.url,v.title,v.time FROM hits JOIN visits AS v
            ON v.id=(SELECT id FROM visits WHERE host=hits.host ORDER BY time DESC,id DESC LIMIT 1)
            ORDER BY hits.visits_count DESC,v.time DESC,v.id DESC", [], visit_row)?;
        self.frequent = Some((version, items.clone()));
        Ok(items)
    }

    fn data(&mut self, query: &str) -> ResultOf<Value> {
        let frequent = self.frequent()?;
        let db = &self.db;
        let bookmarks = rows(
            db,
            "SELECT id,url,title,folder,favorite,sidebar FROM bookmarks ORDER BY id",
            [],
            |r| {
                Ok(
                    json!({"id": r.get::<_, i64>(0)?, "url": r.get::<_, String>(1)?,
                "title": r.get::<_, String>(2)?, "folder": r.get::<_, String>(3)?,
                "favorite": r.get::<_, bool>(4)?, "sidebar": r.get::<_, bool>(5)?}),
                )
            },
        )?;
        let folders = rows(
            db,
            "SELECT name FROM folders ORDER BY name COLLATE NOCASE",
            [],
            |r| Ok(Value::String(r.get(0)?)),
        )?;
        let notes = rows(
            db,
            "SELECT id,text,time FROM notes ORDER BY time DESC,id DESC",
            [],
            |r| {
                Ok(
                    json!({"id": r.get::<_, i64>(0)?, "text": r.get::<_, String>(1)?, "time": r.get::<_, i64>(2)?}),
                )
            },
        )?;
        let permissions = rows(
            db,
            "SELECT origin,permission,allow FROM permissions ORDER BY origin,permission",
            [],
            |r| {
                Ok(
                    json!({"origin": r.get::<_, String>(0)?, "permission": r.get::<_, String>(1)?, "allow": r.get::<_, bool>(2)?}),
                )
            },
        )?;
        let mut closed = Vec::new();
        let mut stmt = db.prepare_cached("SELECT tab FROM recent ORDER BY n DESC")?;
        for item in stmt.query_map([], |r| r.get::<_, String>(0))? {
            // A damaged record must not hide the rest of the library after a restart.
            if let Some(tab) = stored_json(&item?)
                && tab["id"].is_string()
                && tab["url"].is_string()
            {
                closed.push(tab);
            }
        }
        // Move potentially large arrays into the response without cloning every note or bookmark.
        let mut result = json!({});
        result["bookmarks"] = bookmarks;
        result["folders"] = folders;
        result["notes"] = notes;
        result["history"] = self.history(query)?;
        result["frequent"] = frequent;
        result["closed"] = Value::Array(closed);
        result["downloads"] = self.downloads()?;
        result["permissions"] = permissions;
        Ok(result)
    }
}

// Parse Netscape bookmarks as inert tokens. No DOM, script execution or network access.
fn import_html(db: &mut Connection, file: &str) -> ResultOf<usize> {
    const MAX: u64 = 32 * 1024 * 1024;
    let mut source = Vec::new();
    File::open(file)?.take(MAX + 1).read_to_end(&mut source)?;
    if source.len() > MAX as usize {
        return Err("Файл закладок превышает 32 МБ.".into());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut count = 0;
    {
        let mut folder = tx.prepare("INSERT OR IGNORE INTO folders(name) VALUES(?)")?;
        let mut bookmark = tx.prepare(
            "INSERT OR IGNORE INTO bookmarks(url,title,folder,favorite,sidebar) VALUES(?,?,?,0,0)",
        )?;
        let mut paths: Vec<String> = Vec::new();
        let mut pending = String::new();
        let mut text = String::new();
        let mut href = None;
        let mut field = "";
        let mut emitter = html5gum::DefaultEmitter::default();
        emitter.naively_switch_states(true);
        for token in Tokenizer::new_with_emitter(source.as_slice(), emitter).flatten() {
            match token {
                Token::StartTag(tag) if tag.name == b"dl" => {
                    if paths.len() >= 256 {
                        return Err("Слишком большая вложенность папок закладок.".into());
                    }
                    let parent = paths.last().map(String::as_str).unwrap_or_default();
                    let name = match (parent.is_empty(), pending.is_empty()) {
                        (false, false) => clean(&format!("{parent} / {pending}"), 240),
                        (false, true) => parent.to_owned(),
                        _ => std::mem::take(&mut pending),
                    };
                    if !name.is_empty() {
                        folder.execute([&name])?;
                    }
                    paths.push(name);
                    pending.clear();
                }
                Token::EndTag(tag) if tag.name == b"dl" => {
                    paths.pop();
                }
                Token::StartTag(tag) if tag.name == b"a" || tag.name == b"h3" => {
                    field = if tag.name == b"a" { "a" } else { "h3" };
                    text.clear();
                    href = tag
                        .attributes
                        .get(b"href".as_slice())
                        .and_then(|s| web_url(&String::from_utf8_lossy(&s.value)));
                }
                Token::String(part) if !field.is_empty() && text.len() < 4096 => {
                    text.extend(String::from_utf8_lossy(&part.value).chars().take(1024));
                }
                Token::EndTag(tag) if tag.name.as_slice() == field.as_bytes() => {
                    if field == "h3" {
                        pending = clean(&text, 240);
                    } else if let Some(url) = href.take() {
                        let path = paths.last().map(String::as_str).unwrap_or_default();
                        count +=
                            bookmark.execute(params![url.as_str(), label(&text, &url), path])?;
                    }
                    field = "";
                }
                _ => {}
            }
        }
    }
    tx.commit()?;
    Ok(count)
}

fn escape(input: &str) -> String {
    input
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

fn export_html(db: &Connection, file: &str) -> ResultOf<()> {
    // A single ordered query also preserves empty folders without holding all markup in memory.
    let mut groups = db.prepare("WITH names(folder) AS (SELECT '' UNION SELECT name FROM folders UNION SELECT folder FROM bookmarks)
        SELECT names.folder,b.url,b.title FROM names LEFT JOIN bookmarks b ON b.folder=names.folder ORDER BY names.folder,b.id")?;
    let mut items = groups.query([])?;
    let mut out = BufWriter::new(File::create(file)?);
    write!(
        out,
        "<!DOCTYPE NETSCAPE-Bookmark-file-1>\r\n<META HTTP-EQUIV=\"Content-Type\" CONTENT=\"text/html; charset=UTF-8\">\r\n<TITLE>Vela</TITLE>\r\n<H1>Vela</H1>\r\n<DL><p>\r\n"
    )?;
    let mut current = String::new();
    while let Some(row) = items.next()? {
        let name: String = row.get(0)?;
        if name != current {
            if !current.is_empty() {
                write!(out, "</DL><p>\r\n")?;
            }
            if !name.is_empty() {
                write!(out, "<DT><H3>{}</H3>\r\n<DL><p>\r\n", escape(&name))?;
            }
            current = name;
        }
        if let Some(url) = row.get::<_, Option<String>>(1)?
            && let Some(clean) = web_url(&url)
        {
            write!(
                out,
                "<DT><A HREF=\"{}\">{}</A>\r\n",
                escape(clean.as_str()),
                escape(&row.get::<_, String>(2)?)
            )?;
        }
    }
    if !current.is_empty() {
        write!(out, "</DL><p>\r\n")?;
    }
    write!(out, "</DL><p>")?;
    out.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bookmark_tabs_preserves_existing_bookmarks_and_avoids_empty_folders() {
        let mut store = Store::open("", true).unwrap();
        store.call("bookmark", json!({"url":"https://saved.test/", "title":"Original", "favorite":true, "sidebar":true, "folder":"Saved"})).unwrap();
        let original = store.data("").unwrap()["bookmarks"][0].clone();
        let tabs = json!([
            {"url":"https://saved.test", "title":"Change"},
            {"url":"https://NEW.test:443", "title":"First"},
            {"url":"https://new.test/", "title":"Duplicate"},
            {"url":"http://read.test/story", "title":""},
            {"url":"file:///local", "title":"Local"},
            {"url":"vela://settings", "title":"Settings"}
        ]);
        assert_eq!(
            store
                .call("bookmarkTabs", json!({"folder":" Tabs ","tabs":tabs}))
                .unwrap(),
            2
        );
        let data = store.data("").unwrap();
        assert_eq!(data["bookmarks"][0], original);
        assert_eq!(data["bookmarks"][1]["title"], "First");
        assert_eq!(data["bookmarks"][2]["title"], "read.test");
        for item in &data["bookmarks"].as_array().unwrap()[1..] {
            assert_eq!(item["folder"], "Tabs");
            assert_eq!(item["favorite"], false);
            assert_eq!(item["sidebar"], false);
        }
        assert_eq!(data["folders"], json!(["Saved", "Tabs"]));
        for entries in [
            tabs,
            json!([]),
            json!([{"url":"data:text/plain,skip","title":"Skip"}]),
        ] {
            assert_eq!(
                store
                    .call("bookmarkTabs", json!({"folder":"Unused", "tabs":entries}))
                    .unwrap(),
                0
            );
        }
        assert_eq!(store.data("").unwrap(), data);
        let one = json!([{"url":"https://next.test/", "title":"More"}]);
        assert_eq!(
            store
                .call("bookmarkTabs", json!({"folder":"Saved", "tabs":one}))
                .unwrap(),
            1
        );
        assert_eq!(store.data("").unwrap()["folders"], data["folders"]);
    }

    #[test]
    fn bookmark_tabs_validates_folder_and_rolls_back_failed_writes() {
        let mut store = Store::open("", true).unwrap();
        let tabs = json!([{"url":"https://new.test/", "title":"New"}]);
        for folder in [String::new(), "  ".into(), "🪁".repeat(121)] {
            assert!(
                store
                    .call("bookmarkTabs", json!({"folder":folder, "tabs":tabs}))
                    .is_err()
            );
        }
        store
            .db
            .execute_batch(
                "CREATE TEMP TRIGGER reject_folder BEFORE INSERT ON folders
            BEGIN SELECT RAISE(FAIL, 'stop'); END;",
            )
            .unwrap();
        assert!(
            store
                .call("bookmarkTabs", json!({"folder":"Failed", "tabs":tabs}))
                .is_err()
        );
        assert_eq!(store.data("").unwrap()["bookmarks"], json!([]));
        assert_eq!(store.data("").unwrap()["folders"], json!([]));
        store
            .db
            .execute_batch("DROP TRIGGER reject_folder")
            .unwrap();
        assert_eq!(
            store
                .call(
                    "bookmarkTabs",
                    json!({"folder":"🪁".repeat(120), "tabs":tabs})
                )
                .unwrap(),
            1
        );
    }

    #[test]
    fn history_for_host_limits_after_matching_and_orders_ties() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(tmp.path().to_str().unwrap(), false).unwrap();
        store
            .db
            .execute_batch(
                "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<301)
             INSERT INTO visits(url,title,time,host,search)
             SELECT 'https://host.test/', 'test', 42, 'host.test', 'test' FROM n;",
            )
            .unwrap();
        for url in [
            "https://sub.host.test/",
            "https://other.example/host.test",
            "http://[::1]:8080/",
            "https://Пример.РФ/",
        ] {
            store
                .call("visit", json!({"url":url, "title":"host.test"}))
                .unwrap();
        }
        let matches = store.call("historyForHost", json!("HOST.TEST")).unwrap();
        assert_eq!(matches.as_array().unwrap().len(), HISTORY_LIMIT);
        assert_eq!(matches[0]["id"], 301);
        assert_eq!(matches[HISTORY_LIMIT - 1]["id"], 2);
        for (host, expected) in [
            ("[::1]", "http://[::1]:8080/"),
            ("пример.рф", "https://xn--e1afmkfd.xn--p1ai/"),
        ] {
            let visits = store.call("historyForHost", json!(host)).unwrap();
            assert_eq!(visits.as_array().unwrap().len(), 1);
            assert_eq!(visits[0]["url"], expected);
        }
        for invalid in ["", "https://host.test/", "host.test:443", "user@host.test"] {
            assert!(store.call("historyForHost", json!(invalid)).is_err());
        }
    }

    #[test]
    fn forget_many_validates_before_writing_and_rolls_back_sql_errors() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(tmp.path().to_str().unwrap(), false).unwrap();
        for time in 1..=3 {
            store
                .call("visit", json!({"url":"https://batch.test/", "time":time}))
                .unwrap();
        }
        let before = store.data("").unwrap();
        for bad in [
            json!(1),
            json!(null),
            json!([1, 0]),
            json!([1, -2]),
            json!([1, 2.5]),
            json!([1, "2"]),
            json!([1, null]),
            json!([1, MAX_SAFE_INTEGER + 1]),
            json!(vec![1; HISTORY_LIMIT + 1]),
        ] {
            assert!(store.call("forgetMany", bad).is_err());
        }
        assert_eq!(store.data("").unwrap(), before);
        // FAIL can leave earlier rows changed in a single statement. The enclosing
        // transaction must roll them back as well, whichever row is deleted first.
        store
            .db
            .execute_batch(
                "CREATE TEMP TRIGGER fail_after_one BEFORE DELETE ON visits
            WHEN (SELECT count(*) FROM visits) = 2 BEGIN SELECT RAISE(FAIL, 'stop'); END;",
            )
            .unwrap();
        assert!(store.call("forgetMany", json!([1, 2, 3])).is_err());
        assert_eq!(store.data("").unwrap(), before);
        store
            .db
            .execute_batch("DROP TRIGGER fail_after_one")
            .unwrap();
        assert_eq!(
            store
                .call("forgetMany", json!(vec![1; HISTORY_LIMIT]))
                .unwrap(),
            1
        );
        assert_eq!(
            store
                .call("forgetMany", json!([1, MAX_SAFE_INTEGER]))
                .unwrap(),
            0
        );
    }

    #[test]
    fn forget_many_refreshes_frequent_sites_and_completion() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().to_str().unwrap();
        let mut store = Store::open(dir, false).unwrap();
        let visit =
            |url: &str, title: &str, time: i64| json!({"url":url,"title":title,"time":time});
        for entry in [
            visit("https://one.batch.test/", "first", 1),
            visit("https://one.batch.test/", "second", 2),
            visit("https://two.batch.test/", "third", 3),
            visit("https://three.batch.test/", "fourth", 4),
        ] {
            store.call("visit", entry).unwrap();
        }
        let complete = |popular| crate::suggest::query(dir, "batch.test", popular).unwrap();
        assert_eq!(store.frequent().unwrap()[0]["title"], "second");
        assert_eq!(complete(true)[0]["count"], 2);
        assert_eq!(store.call("forgetMany", json!([2, 4, 4, 99])).unwrap(), 2);
        assert_eq!(store.frequent().unwrap(), store.history("").unwrap());
        for popular in [false, true] {
            assert_eq!(
                complete(popular),
                json!([
                    {"url":"https://two.batch.test/", "title":"third", "count":1},
                    {"url":"https://one.batch.test/", "title":"first", "count":1}
                ])
            );
        }
    }
}

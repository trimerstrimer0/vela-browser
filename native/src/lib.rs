mod address;
mod memory;

#[napi]
pub fn is_local_drive(drive: String) -> bool {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetDriveTypeW(root: *const u16) -> u32;
        }
        let [letter, b':', b'\\'] = *drive.as_bytes() else {
            return false;
        };
        if !letter.is_ascii_alphabetic() {
            return false;
        }
        let root = [u16::from(letter), 58, 92, 0];
        // SAFETY: root is a NUL-terminated UTF-16 drive root valid throughout this call.
        matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 5 | 6)
    }
    #[cfg(not(windows))]
    {
        let _ = drive;
        false
    }
}

#[test]
fn rejects_non_drive_roots() {
    for input in [
        "",
        "C:",
        "1:\\",
        "C:\\folder",
        "\\\\server\\share\\",
        "C:\\0",
    ] {
        assert!(!is_local_drive(input.to_owned()));
    }
}
#[napi]
pub fn resolve_address(
    input: String,
    template: String,
    shortcuts: String,
    https: bool,
    search_only: bool,
) -> Result<String> {
    address::resolve(&input, &template, &shortcuts, https, search_only).map_err(Error::from_reason)
}
mod protection;
mod suggest;

#[napi]
pub fn block_request(url: String, ads: bool, trackers: bool) -> bool {
    protection::block_request(&url, ads, trackers)
}
#[napi]
pub fn site(url: String) -> String {
    protection::site(&url)
}
mod import;
mod store;
use napi::{Env, Error, Result, Task, bindgen_prelude::AsyncTask};
use napi_derive::napi;
use serde_json::Value;
use std::path::PathBuf;

fn encode(v: std::result::Result<Value, String>) -> Result<String> {
    v.map(|v| v.to_string()).map_err(Error::from_reason)
}
#[napi]
pub fn sleep_plan(
    pages: String,
    now: f64,
    minutes: u32,
    limit: u32,
    manual: bool,
) -> Result<String> {
    encode(memory::plan(&pages, now as u64, minutes, limit, manual))
}

#[napi]
pub struct Database(Option<store::Store>);
#[napi]
impl Database {
    #[napi(constructor)]
    pub fn new(dir: String, private_mode: bool) -> Result<Self> {
        store::Store::open(&dir, private_mode)
            .map(|v| Self(Some(v)))
            .map_err(Error::from_reason)
    }
    #[napi]
    pub fn call(&mut self, name: String, input: String) -> Result<String> {
        let db = self
            .0
            .as_mut()
            .ok_or_else(|| Error::from_reason("Профиль закрыт."))?;
        let arg = serde_json::from_str(&input)
            .map_err(|_| Error::from_reason("Неверный формат данных."))?;
        encode(db.call(&name, arg))
    }
    #[napi]
    pub fn close(&mut self) {
        self.0.take();
    }
}

// Only the trusted host selects the destination profile. Long reads run in
// libuv's worker pool and never borrow the main thread's SQLite connection.
pub enum Job {
    Profiles,
    Suggest(String, String, bool),
    Import(String, String, bool, bool),
}
fn local_root() -> Result<PathBuf> {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .ok_or_else(|| Error::from_reason("Папка локальных профилей недоступна."))
}
impl Task for Job {
    type Output = String;
    type JsValue = String;
    fn compute(&mut self) -> Result<String> {
        encode(match self {
            Job::Suggest(dir, q, popular) => suggest::query(dir, q, *popular),
            Job::Profiles => import::profiles(&local_root()?),
            Job::Import(dir, profile, b, h) => import::import(&local_root()?, dir, profile, *b, *h),
        })
    }
    fn resolve(&mut self, _env: Env, value: String) -> Result<String> {
        Ok(value)
    }
}
#[napi]
pub fn suggestions(dir: String, q: String, popular: bool) -> AsyncTask<Job> {
    AsyncTask::new(Job::Suggest(dir, q, popular))
}
#[napi]
pub fn browser_profiles() -> AsyncTask<Job> {
    AsyncTask::new(Job::Profiles)
}
#[napi]
pub fn import_browser(
    dir: String,
    profile: String,
    bookmarks: bool,
    history: bool,
) -> AsyncTask<Job> {
    AsyncTask::new(Job::Import(dir, profile, bookmarks, history))
}

//! Edits only the `[mcp_servers.modelbridge]` block of Codex's config.toml. All
//! other text stays as it is; the file is parsed before and after, and the edit
//! is refused if anything else would change.

use toml::{Table, Value};

use super::integrations::{Failure, Kind, SERVER};

pub struct Entry<'a> {
    pub command: &'a [String],
    pub env: Vec<(String, String)>,
    pub timeout_sec: u32,
}

/// Header path of a table line: `[a."b.c"]` → `["a", "b.c"]`.
fn header(line: &str) -> Option<Vec<String>> {
    let t = line.trim();
    if !t.starts_with('[') {
        return None;
    }
    // A header alone is a valid document; its nested keys are the path.
    let mut v = Value::Table(t.parse::<Table>().ok()?);
    let mut path = vec![];
    loop {
        v = match v {
            Value::Table(t) => {
                let Some((k, inner)) = t.into_iter().next() else { return Some(path) };
                path.push(k);
                inner
            }
            Value::Array(a) => a.into_iter().next()?,
            _ => return None,
        };
    }
}

struct Doc<'a> {
    lines: Vec<&'a str>,
    headers: Vec<Option<Vec<String>>>,
    eol: &'static str,
}

fn scan(text: &str) -> Doc<'_> {
    let lines: Vec<&str> = text.split('\n').map(|l| l.strip_suffix('\r').unwrap_or(l)).collect();
    let mut open: Option<&str> = None;
    let headers = lines
        .iter()
        .map(|l| {
            let h = if open.is_none() { header(l) } else { None };
            // A "[…]" line inside a multi-line string is not a header.
            for delimiter in ["\"\"\"", "'''"] {
                for _ in l.matches(delimiter) {
                    open = match open {
                        None => Some(delimiter),
                        Some(d) if d == delimiter => None,
                        o => o,
                    };
                }
            }
            h
        })
        .collect();
    Doc { lines, headers, eol: if text.contains("\r\n") { "\r\n" } else { "\n" } }
}

impl Doc<'_> {
    fn is_ours(&self, i: usize) -> bool {
        self.headers[i].as_ref().is_some_and(|h| h.len() >= 2 && h[0] == "mcp_servers" && h[1] == SERVER)
    }
    /// Marks the lines of our table and its sub-tables; trailing blank and
    /// comment lines belong to whatever follows.
    fn ours(&self) -> Vec<bool> {
        let mut mark = vec![false; self.lines.len()];
        let mut i = 0;
        while i < self.lines.len() {
            if !self.is_ours(i) {
                i += 1;
                continue;
            }
            let end = (i + 1..self.lines.len()).find(|j| self.headers[*j].is_some()).unwrap_or(self.lines.len());
            let blank = |l: &str| l.trim().is_empty() || l.trim().starts_with('#');
            let last = (i..end).rev().find(|j| *j == i || !blank(self.lines[*j])).unwrap_or(i);
            mark[i..=last].fill(true);
            i = end;
        }
        mark
    }
}

pub fn parse(text: &str) -> Result<Table, Failure> {
    text.parse::<Table>().map_err(|e| {
        let reason = e.message().lines().next().unwrap_or_default().to_string();
        Failure::new(Kind::CorruptConfig, format!("The Codex configuration file is not valid TOML: {reason}"))
    })
}

pub fn entry_of(doc: &Table) -> Option<&Table> {
    doc.get("mcp_servers")?.as_table()?.get(SERVER)?.as_table()
}

fn without_ours(mut doc: Table) -> Table {
    if let Some(servers) = doc.get_mut("mcp_servers").and_then(Value::as_table_mut) {
        servers.remove(SERVER);
        if servers.is_empty() {
            doc.remove("mcp_servers");
        }
    }
    doc
}

fn quoted(s: &str) -> String {
    serde_json::to_string(s).unwrap_or_default()
}

pub fn render(e: &Entry) -> Vec<String> {
    let args: Vec<String> = e.command[1..].iter().map(|a| quoted(a)).collect();
    let mut out = vec![
        format!("[mcp_servers.{SERVER}]"),
        format!("command = {}", quoted(&e.command[0])),
        format!("args = [{}]", args.join(", ")),
        format!("tool_timeout_sec = {}", e.timeout_sec),
        String::new(),
        format!("[mcp_servers.{SERVER}.env]"),
    ];
    out.extend(e.env.iter().map(|(k, v)| format!("{k} = {}", quoted(v))));
    out
}

fn verified(before: &str, after: String, present: bool) -> Result<String, Failure> {
    let refuse = |m: &str| Err(Failure::new(Kind::VerifyFailed, m));
    let new = parse(&after)?;
    if entry_of(&new).is_some() != present {
        return refuse("Refusing to write: the modelbridge entry did not come out as expected.");
    }
    if without_ours(parse(before)?) != without_ours(new) {
        return refuse("Refusing to write: the edit would change other settings.");
    }
    Ok(after)
}

fn editable<'a>(text: &'a str) -> Result<(Doc<'a>, Vec<bool>), Failure> {
    let has = entry_of(&parse(text)?).is_some();
    let doc = scan(text);
    let ours = doc.ours();
    if has && !ours.contains(&true) {
        return Err(Failure::new(
            Kind::Unsupported,
            "The existing modelbridge entry uses a layout the app cannot edit safely (inline table). Edit it manually.",
        ));
    }
    Ok((doc, ours))
}

pub fn upsert(text: &str, entry: &Entry) -> Result<String, Failure> {
    let (doc, ours) = editable(text)?;
    let block = render(entry);
    let mut out: Vec<String> = vec![];
    match ours.iter().position(|o| *o) {
        Some(first) => {
            for (i, l) in doc.lines.iter().enumerate() {
                if i == first {
                    out.extend(block.iter().cloned());
                }
                if !ours[i] {
                    out.push(l.to_string());
                }
            }
        }
        None => {
            out.extend(text.trim_end_matches(['\r', '\n']).split('\n').map(|l| l.trim_end_matches('\r').to_string()));
            if out.iter().all(String::is_empty) {
                out.clear();
            } else {
                out.push(String::new());
            }
            out.extend(block);
            out.push(String::new());
        }
    }
    verified(text, out.join(doc.eol), true)
}

pub fn remove(text: &str) -> Result<String, Failure> {
    let (doc, ours) = editable(text)?;
    if !ours.contains(&true) {
        return Ok(text.into());
    }
    let mut out: Vec<&str> = vec![];
    for (l, _) in doc.lines.iter().zip(&ours).filter(|(_, o)| !**o) {
        // Collapses the blank lines left where the block was.
        if !(l.is_empty() && out.last() == Some(&"")) {
            out.push(l);
        }
    }
    verified(text, out.join(doc.eol), false)
}

/// Sets `tool_timeout_sec` after `codex mcp add`, which cannot.
pub fn set_timeout(text: &str, seconds: u32) -> Result<String, Failure> {
    let (doc, _) = editable(text)?;
    let start = (0..doc.lines.len()).find(|i| doc.is_ours(*i) && doc.headers[*i].as_ref().is_some_and(|h| h.len() == 2));
    let Some(start) = start else {
        return Err(Failure::new(Kind::VerifyFailed, "The modelbridge entry was not found after adding it."));
    };
    let end = (start + 1..doc.lines.len()).find(|j| doc.headers[*j].is_some()).unwrap_or(doc.lines.len());
    let mut out: Vec<String> = doc.lines.iter().map(|l| l.to_string()).collect();
    let line = format!("tool_timeout_sec = {seconds}");
    let is_key = |l: &str| l.trim_start().strip_prefix("tool_timeout_sec").is_some_and(|r| r.trim_start().starts_with('='));
    match (start + 1..end).find(|i| is_key(&out[*i])) {
        Some(i) => out[i] = line,
        None => out.insert(start + 1, line),
    }
    verified(text, out.join(doc.eol), true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const OTHER: &str = "# my config\r\nmodel = \"gpt\"\r\nnote = \"\"\"\r\n[mcp_servers.modelbridge]\r\n\"\"\"\r\n\r\n[mcp_servers.\"other.one\"]\r\ncommand = \"x\"\r\n";

    fn entry(command: &[String]) -> Entry<'_> {
        Entry { command, env: vec![("MODELBRIDGE_TOKEN".into(), "t".into())], timeout_sec: 300 }
    }

    #[test]
    fn adds_replaces_and_removes_only_our_block() {
        let first = [r"C:\Program Files\MB.exe".to_string(), "--cli".into(), "bridge".into()];
        let one = upsert(OTHER, &entry(&first)).unwrap();
        assert!(one.starts_with(OTHER), "existing bytes untouched");
        assert!(!one.replace("\r\n", "").contains('\n'), "keeps CRLF");
        assert_eq!(entry_of(&parse(&one).unwrap()).unwrap()["command"].as_str(), Some(first[0].as_str()));
        let second = ["b".to_string()];
        let with_tail = format!("{one}\r\n# tail\r\n[z]\r\na = 1\r\n");
        let two = upsert(&with_tail, &entry(&second)).unwrap();
        assert!(two.contains("# tail") && two.matches("[mcp_servers.modelbridge]").count() == 2);
        let gone = remove(&two).unwrap();
        assert!(entry_of(&parse(&gone).unwrap()).is_none() && gone.contains("other.one") && gone.contains("# tail"));
        assert_eq!(remove(OTHER).unwrap(), OTHER);
        assert!(upsert("", &entry(&second)).unwrap().starts_with("[mcp_servers.modelbridge]"));
    }

    #[test]
    fn refuses_what_it_cannot_edit() {
        let e = ["b".to_string()];
        assert_eq!(upsert("a = [", &entry(&e)).unwrap_err().kind, Kind::CorruptConfig);
        let inline = "mcp_servers = { modelbridge = { command = \"x\" } }\n";
        assert_eq!(upsert(inline, &entry(&e)).unwrap_err().kind, Kind::Unsupported);
    }

    #[test]
    fn sets_the_timeout() {
        let text = "[mcp_servers.modelbridge]\ncommand = \"x\"\n\n[mcp_servers.modelbridge.env]\nA = \"1\"\n";
        let t = set_timeout(&set_timeout(text, 5).unwrap(), 300).unwrap();
        assert_eq!(t.matches("tool_timeout_sec = 300").count(), 1);
        assert!(!t.contains("= 5"));
    }
}

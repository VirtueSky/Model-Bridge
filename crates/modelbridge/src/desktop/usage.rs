//! Totals, costs and CSV from `usage_daily`. Money is integer micro-USD, summed
//! exactly and rounded once at the end.

use std::collections::{BTreeSet, HashMap};

use chrono::{Days, NaiveDate};
use serde::Serialize;
use serde_json::{json, Value};

use crate::types::{usage_source, Price, UsageRow};

const MTOK: i128 = 1_000_000;

#[derive(Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Totals {
    pub requests: i64,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_input_tokens: i64,
    pub images: i64,
    pub unknown_usage: i64,
}
impl Totals {
    fn add(&mut self, r: &UsageRow) {
        self.requests += r.requests;
        self.input_tokens += r.input;
        self.output_tokens += r.output;
        self.cached_input_tokens += r.cached;
        self.images += r.images;
        self.unknown_usage += r.unknown;
    }
    pub fn of(rows: &[UsageRow]) -> Totals {
        let mut t = Totals::default();
        rows.iter().for_each(|r| t.add(r));
        t
    }
}

/// Cost in micro-USD × 1M. OpenAI counts cached tokens inside `input_tokens`,
/// Anthropic beside them.
fn cost(r: &UsageRow, p: &Price) -> i128 {
    let n = i128::from;
    let (input, cached) = (n(r.input), n(r.cached));
    let cached_price = n(p.cached_input_per_mtok_micros.unwrap_or(p.input_per_mtok_micros));
    let (plain, cached) = if r.provider_id == "openai" { ((input - cached).max(0), cached.min(input)) } else { (input, cached) };
    plain * n(p.input_per_mtok_micros)
        + cached * cached_price
        + n(r.output) * n(p.output_per_mtok_micros)
        + n(r.images) * n(p.per_image_micros.unwrap_or(0)) * MTOK
}
fn micros(scaled: i128) -> i64 {
    ((scaled + MTOK / 2) / MTOK) as i64
}

struct Group {
    label: String,
    totals: Totals,
    cost: Option<i128>,
    sources: BTreeSet<&'static str>,
}

/// `group_by`: none, provider, model or client.
pub fn summarize(rows: &[UsageRow], prices: &[Price], from: &str, to: &str, group_by: &str, names: &HashMap<String, String>) -> Value {
    let parse = |d: &str| NaiveDate::parse_from_str(d, "%Y-%m-%d").ok();
    let mut days: Vec<(String, Totals)> = vec![];
    if let (Some(mut d), Some(end)) = (parse(from), parse(to)) {
        while d <= end && days.len() < 3660 {
            days.push((d.to_string(), Totals::default()));
            d = d + Days::new(1);
        }
    }
    let mut by_source = HashMap::from([("subscription", Totals::default()), ("api", Totals::default())]);
    let mut total_cost: Option<i128> = None;
    let mut unpriced = 0;
    let mut groups: Vec<(String, Group)> = vec![];
    for r in rows {
        let source = usage_source(&r.provider_id);
        by_source.entry(source).or_default().add(r);
        if let Ok(i) = days.binary_search_by(|(d, _)| d.as_str().cmp(&r.day)) {
            days[i].1.add(r);
        }
        // Subscription usage is never turned into money.
        let price = prices.iter().find(|p| source == "api" && p.provider_id == r.provider_id && p.model_id == r.model_id);
        let c = price.map(|p| cost(r, p));
        match c {
            Some(c) => *total_cost.get_or_insert(0) += c,
            None if source == "api" => unpriced += r.requests - r.unknown,
            None => {}
        }
        let (key, label) = match group_by {
            "provider" => (r.provider_id.clone(), None),
            "model" => (format!("{}/{}", r.provider_id, r.model_id), None),
            "client" => (r.client_id.clone(), names.get(&r.client_id).cloned()),
            _ => continue,
        };
        let i = groups.iter().position(|(k, _)| *k == key).unwrap_or_else(|| {
            let label = label.unwrap_or_else(|| key.clone());
            groups.push((key, Group { label, totals: Totals::default(), cost: None, sources: BTreeSet::new() }));
            groups.len() - 1
        });
        let g = &mut groups[i].1;
        g.totals.add(r);
        g.sources.insert(source);
        if let Some(c) = c {
            *g.cost.get_or_insert(0) += c;
        }
    }
    groups.sort_by(|(_, a), (_, b)| {
        let tokens = |g: &Group| g.totals.input_tokens + g.totals.output_tokens;
        tokens(b).cmp(&tokens(a)).then(b.totals.requests.cmp(&a.totals.requests)).then(a.label.cmp(&b.label))
    });
    let with = |t: &Totals, extra: Value| {
        let mut v = json!(t);
        if let (Value::Object(v), Value::Object(e)) = (&mut v, extra) {
            v.extend(e);
        }
        v
    };
    let totals = Totals::of(rows);
    let cost = total_cost.map(|c| json!({ "micros": micros(c), "excludedUnknown": totals.unknown_usage, "unpricedRequests": unpriced }));
    json!({
        "totals": with(&totals, json!({ "cost": cost })),
        "bySource": by_source,
        "daily": days.iter().map(|(d, t)| with(t, json!({ "day": d }))).collect::<Vec<_>>(),
        "groups": groups.iter().map(|(key, g)| with(&g.totals, json!({
            "key": key,
            "label": g.label,
            "source": if g.sources.len() == 1 { *g.sources.iter().next().unwrap_or(&"api") } else { "mixed" },
            "costMicros": g.cost.map(micros),
        }))).collect::<Vec<_>>(),
        "hasPrices": !prices.is_empty(),
    })
}

/// Quotes a cell and stops spreadsheets from running it as a formula.
fn cell(v: &str) -> String {
    let v = if v.starts_with(['=', '+', '-', '@', '\t', '\r']) { format!("'{v}") } else { v.to_string() };
    if v.contains(['"', ',', '\r', '\n', '\'']) {
        format!("\"{}\"", v.replace('"', "\"\""))
    } else {
        v
    }
}

/// UTF-8 with BOM, so Excel opens Vietnamese names correctly.
pub fn csv(rows: &[UsageRow], names: &HashMap<String, String>) -> String {
    let header = "day,provider,model,client,requests,input_tokens,output_tokens,cached_input_tokens,images,requests_without_usage";
    let mut out = format!("\u{feff}{header}\r\n");
    for r in rows {
        let client = names.get(&r.client_id).unwrap_or(&r.client_id);
        let text = [&r.day, &r.provider_id, &r.model_id, client].map(|t| cell(t)).join(",");
        out += &format!("{text},{},{},{},{},{},{}\r\n", r.requests, r.input, r.output, r.cached, r.images, r.unknown);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(day: &str, provider: &str, client: &str, input: i64, output: i64, cached: i64) -> UsageRow {
        UsageRow {
            day: day.into(),
            provider_id: provider.into(),
            model_id: "m".into(),
            client_id: client.into(),
            requests: 1,
            input,
            output,
            cached,
            images: 0,
            unknown: 0,
        }
    }

    #[test]
    fn costs_groups_and_days() {
        let price = |p: &str| Price {
            provider_id: p.into(),
            model_id: "m".into(),
            input_per_mtok_micros: 3_000_000,
            output_per_mtok_micros: 15_000_000,
            cached_input_per_mtok_micros: Some(300_000),
            per_image_micros: None,
            updated_at: String::new(),
        };
        let rows = [
            row("2026-12-01", "openai", "a", 1_000_000, 0, 400_000),
            row("2026-12-02", "anthropic", "a", 1_000_000, 0, 400_000),
            row("2026-12-02", "claude-cli", "b", 5_000_000, 0, 0),
        ];
        let names = HashMap::from([("a".to_string(), "Claude".to_string())]);
        let prices = [price("openai"), price("anthropic"), price("claude-cli")];
        let s = summarize(&rows, &prices, "2026-12-01", "2026-12-03", "client", &names);
        // openai 0.6M×$3 + 0.4M×$0.3 = $1.92; anthropic 1M×$3 + 0.4M×$0.3 = $3.12; subscription is free.
        assert_eq!(s["totals"]["cost"]["micros"], 5_040_000);
        assert_eq!(s["bySource"]["subscription"]["inputTokens"], 5_000_000);
        assert_eq!(s["daily"].as_array().unwrap().len(), 3);
        assert_eq!((&s["groups"][0]["label"], &s["groups"][0]["costMicros"]), (&json!("b"), &Value::Null));
        assert_eq!((&s["groups"][1]["label"], &s["groups"][1]["source"]), (&json!("Claude"), &json!("api")));
        assert_eq!(summarize(&rows, &[], "2026-12-01", "2026-12-01", "none", &names)["totals"]["cost"], Value::Null);
    }

    #[test]
    fn csv_is_safe_for_spreadsheets() {
        let names = HashMap::from([("a".to_string(), "=HYPERLINK(\"x\")".to_string())]);
        let text = csv(&[row("2026-12-01", "openai", "a", 1, 2, 3)], &names);
        assert!(text.starts_with('\u{feff}') && text.contains("\"'=HYPERLINK(\"\"x\"\")\",1,1,2,3,0,0\r\n"), "{text}");
    }
}

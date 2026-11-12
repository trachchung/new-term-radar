"""Repo Hub: every trending repo the radar reads, one row each, with the sources that listed it.

Leads keep only new names; the hub is a view, so old repos having a good week stay in it too.
Sources: breakout (the GitHub search, star farms already dropped), GitHub trending for the day, the
week and the month (the RSS mirror), and the latest HelloGitHub issue. A repo stays RETAIN_DAYS
after a source last listed it (state/repos.json.gz).

Trending and HelloGitHub carry no stars or birth date: one GitHub API call per repo fills them in,
once a day, at most LOOKUPS a run (fewer without a token). Written beside the report:
repos.json (the data, which the Cloudflare reader serves) and repos.html (one file, data inside).
"""
from __future__ import annotations

import json
import os
import sqlite3
from datetime import date, timedelta
from pathlib import Path

from . import breakout, feeds, snap

RETAIN_DAYS = 30
# ponytail: a fixed cap per run, a GraphQL batch of 100 repos a call if the hub ever outgrows it
LOOKUPS = 150
LOOKUPS_NO_TOKEN = 40
HERE = Path(__file__).parent
TRENDING = {f"trending_{s}": s for s in ("daily", "weekly", "monthly")}


def listed(cfg: dict, bo: dict, today: date) -> tuple[dict[str, dict], list[str]]:
    """What each source lists today: owner/repo -> description, stars, created, {source: url}."""
    seen: dict[str, dict] = {}
    errors = []

    def add(full: str, source: str, url: str, about: str = "", **meta) -> None:
        row = seen.setdefault(full.lower(), {"repo": full, "description": "", "sources": {}})
        row["sources"][source] = url
        row["description"] = row["description"] or about
        row.update({k: v for k, v in meta.items() if v is not None})

    c = cfg["breakout"]
    since = today - timedelta(days=c["window_days"])
    search = f"https://github.com/search?q=created%3A%3E%3D{since}+stars%3A%3E%3D{c['min_stars']}&type=repositories&s=stars"
    for r in bo.get("breakouts") or []:
        add(r["repo"], "breakout", search, r["description"], stars=r["stars"], created=r["created"])
    for source, span in TRENDING.items():
        try:
            for full, about in feeds.trending_rss(span):
                add(full, source, f"https://github.com/trending?since={span}", about)
        except (OSError, ValueError) as exc:
            errors.append(f"{source}: {str(exc)[:120]}")
    try:
        issue, items = feeds.hellogithub_issue()
        for _, link, desc in items:
            if link.startswith("https://github.com/") and link.count("/") >= 4:
                add("/".join(link.split("/")[3:5]), "hellogithub", f"https://hellogithub.com/periodical/volume/{issue}", desc)
    except (OSError, ValueError) as exc:
        errors.append(f"hellogithub: {str(exc)[:120]}")
    return seen, errors


def update(hub: dict, seen: dict[str, dict], today: str) -> dict:
    """Today's listings merged into the kept rows; a row's sources add up, rows unlisted for RETAIN_DAYS go."""
    for key, row in seen.items():
        kept = hub.setdefault(key, {"repo": row["repo"], "first": today, "sources": {}})
        kept["sources"].update(row["sources"])
        kept["last"] = today
        kept["description"] = row["description"] or kept.get("description", "")
        for k in ("stars", "created"):
            if k in row:
                kept[k], kept["checked"] = row[k], today
    cutoff = (date.fromisoformat(today) - timedelta(days=RETAIN_DAYS)).isoformat()
    return {k: v for k, v in hub.items() if v["last"] >= cutoff}


def fill(hub: dict, today: str) -> None:
    """Stars and birth date for rows listed today and not checked today, newest listings first."""
    token = os.environ.get("GITHUB_TOKEN") or os.environ.get("GH_TOKEN")
    todo = [r for r in hub.values() if r["last"] == today and r.get("checked") != today]
    for row in todo[:LOOKUPS if token else LOOKUPS_NO_TOKEN]:
        try:
            data = breakout._get(f"/repos/{row['repo']}")
        except (OSError, ValueError):
            continue
        row.update(stars=data["stargazers_count"], created=data["created_at"][:10], checked=today)
        row["description"] = row["description"] or (data.get("description") or "")[:200]


def hub(cfg: dict, state: Path, bo: dict, conn: sqlite3.Connection, today: date | None = None) -> dict:
    today = today or date.today()
    today_s = today.isoformat()
    path = state / "repos.json.gz"
    seen, errors = listed(cfg, bo, today)
    kept = update(snap.load(path) or {}, seen, today_s)
    fill(kept, today_s)
    snap.save(path, kept)
    leads = {t for (t,) in conn.execute("SELECT term FROM leads")}
    young = (date.fromisoformat(today_s) - timedelta(days=cfg["breakout"]["window_days"])).isoformat()
    rows = [{**r, "lead": breakout.repo_term(r["repo"].split("/", 1)[1]) in leads,
             "young": bool(r.get("created")) and r["created"] >= young} for r in kept.values()]
    return {"updated": today_s, "lang": "zh" if str(cfg["lang"]).lower().startswith("zh") else "en", "young_days": cfg["breakout"]["window_days"],
            "rows": sorted(rows, key=lambda r: (r["last"], r.get("stars") or 0), reverse=True), "errors": errors}


def page(data: dict) -> str:
    """One standalone file: the reader's hub page with its style, script and data inside."""
    shell = (HERE / "hub.html").read_text()
    blob = json.dumps(data, ensure_ascii=False).replace("</", "<\\/")
    return (shell.replace('<link rel="stylesheet" href="/hub.css">', f"<style>{(HERE / 'hub.css').read_text()}</style>")
                 .replace('<script src="/hub.js" defer></script>',
                          f'<script id="hub-data" type="application/json">{blob}</script>\n'
                          f"<script>{(HERE / 'hub-client.txt').read_text()}</script>"))


def write(data: dict, out: Path) -> None:
    out.with_name("repos.json").write_text(json.dumps(data, ensure_ascii=False))
    out.with_name("repos.html").write_text(page(data))

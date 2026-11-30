"""Markdown and JSON exports."""
from __future__ import annotations

from typing import Any

from .analyze import fmt_ts


def video_markdown(v: dict[str, Any], projects_by_id: dict[int, str] | None = None) -> str:
    a = v.get("analysis") or {}
    L = [f"# {v['title']}", ""]
    meta = [f"- **Platform:** {v['platform']}"]
    if v.get("source_url"):
        meta.append(f"- **Source:** {v['source_url']}")
    if v.get("creator"):
        meta.append(f"- **Creator:** {v['creator']}")
    if v.get("duration_s"):
        meta.append(f"- **Duration:** {fmt_ts(v['duration_s'])}")
    meta.append(f"- **Processed:** {v.get('processed_at') or v['created_at']}")
    meta.append(f"- **Categories:** {', '.join(v.get('categories') or []) or '—'}")
    meta.append(f"- **Tags:** {', '.join(v.get('tags') or []) or '—'}")
    meta.append(f"- **Implementation status:** {v.get('implementation_status')}")
    if projects_by_id and v.get("project_ids"):
        meta.append(f"- **Projects:** {', '.join(projects_by_id.get(p, str(p)) for p in v['project_ids'])}")
    L += meta
    if a.get("degraded"):
        L += ["", "> AI analysis unavailable for this video — extractive summary only."]
    if a.get("summary"):
        L += ["", "## Summary", a["summary"]]
    if a.get("detailed_breakdown"):
        L += ["", "## Detailed breakdown"] + [f"- **[{fmt_ts(d.get('timestamp'))}] {d['concept']}** — {d['explanation']}" for d in a["detailed_breakdown"]]
    if a.get("key_takeaways"):
        L += ["", "## Key takeaways"] + [f"- {t}" for t in a["key_takeaways"]]
    if a.get("tools"):
        L += ["", "## Tools, websites & technologies"] + [
            f"- **{t['name']}** ({t['kind']}){' — ' + t['url'] if t.get('url') else ''}: {t.get('context', '')}" for t in a["tools"]]
    if a.get("timestamps"):
        L += ["", "## Timestamps"] + [f"- `{fmt_ts(t['t'])}` {t['label']}" for t in a["timestamps"]]
    if a.get("visual_information"):
        L += ["", "## Visual information"] + [f"- [{fmt_ts(x.get('t'))}] ({x['source']}) {x['description']}" for x in a["visual_information"]]
    if a.get("implementation_steps"):
        L += ["", "## Implementation steps"] + [f"{i}. **{s['title']}** — {s['details']}" for i, s in enumerate(a["implementation_steps"], 1)]
    if a.get("claims"):
        L += ["", "## Claims & accuracy", "_Assessments by a local model; not independently verified._", ""]
        L += [f"- [{fmt_ts(c.get('timestamp'))}] \"{c['claim']}\" — **{c['assessment'].replace('_', ' ')}**. {c.get('note', '')}" for c in a["claims"]]
    if a.get("concerns"):
        L += ["", "## Concerns"] + [f"- **{c['severity']}** — {c['issue']}: {c['explanation']}" for c in a["concerns"]]
    if a.get("project_relevance"):
        L += ["", "## Relevance to my projects"] + [f"- **{r['project_name']}** ({int(r['score'] * 100)}%): {r['reason']}" for r in a["project_relevance"]]
    if v.get("notes"):
        L += ["", "## Notes", v["notes"]]
    tr = (v.get("transcript") or {}).get("segments") or []
    if tr:
        L += ["", "## Transcript"] + [f"`{fmt_ts(s['start'])}` {s['text']}  " for s in tr]
    ocr = [f for f in v.get("frames") or [] if f.get("ocr_text")]
    if ocr:
        L += ["", "## On-screen text"] + [f"- `{fmt_ts(f['t'])}` " + f["ocr_text"].replace("\n", " / ") for f in ocr]
    return "\n".join(L).strip() + "\n"


def library_markdown(videos: list[dict], projects_by_id: dict[int, str]) -> str:
    parts = ["# Reel Intelligence library export", "", f"{len(videos)} videos", ""]
    for v in videos:
        parts.append(video_markdown(v, projects_by_id))
        parts.append("\n---\n")
    return "\n".join(parts)

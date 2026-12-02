#!/usr/bin/env python3
"""Read-only checks for Markdown drafts: CJK/ASCII spacing, stray spaces, and placeholders."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

CJK = r"\u4e00-\u9fff"
CJK_PUNCT = r"，。！？；：、（）《》【】「」『』“”‘’"

RE_FENCE = re.compile(r"^\s*(```|~~~)")
RE_HR = re.compile(r"^\s*(?:[-*_]\s*){3,}$")
RE_TABLE_SEP = re.compile(r"^\s*\|?(?:\s*:?-{3,}:?\s*\|)+\s*:?-{3,}:?\s*\|?\s*$")
RE_PREFIX = re.compile(
    r"^(?:"
    r"#{1,6}[ \t]+"
    r"|(?:>[ \t]*)+"
    r"|[ \t]*[-*+][ \t]+(?:\[[ xX]\][ \t]+)?"
    r"|[ \t]*\d+[.)][ \t]+"
    r")"
)

RE_INLINE_CODE = re.compile(r"`[^`\n]+`")
RE_IMAGE = re.compile(r"!\[([^\]]*)\]\([^)\n]+\)")
RE_LINK = re.compile(r"\[([^\]]+)\]\([^)\n]+\)")
RE_EMPH_DOUBLE = re.compile(r"(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1")
RE_EMPH_SINGLE = re.compile(r"(?<!\*)\*(?=\S)([^*\n]+?)(?<=\S)\*(?!\*)")

RE_CJK_ASCII_SPACE = re.compile(
    rf"([{CJK}])[ \t]+([A-Za-z0-9])|([A-Za-z0-9])[ \t]+([{CJK}])"
)
RE_CJK_CJK_SPACE = re.compile(rf"[{CJK}][ \t]+[{CJK}]")
RE_CJK_PUNCT_SPACE = re.compile(
    rf"[{CJK}][ \t]+[{CJK_PUNCT}]|[{CJK_PUNCT}][ \t]+[{CJK}]"
)
RE_MULTI_SPACE = re.compile(r"[ \t]{2,}")
RE_BAD_WS = re.compile(r"[\u00a0\u200b\u200c\u200d\ufeff]")
RE_MID_FULLWIDTH_SPACE = re.compile(r"\u3000")
RE_TODO = re.compile(r"\[\[TODO[^\]]*\]\]|【待补(?:图|充|写)[^】]*】")
RE_PLACEHOLDER_TITLE = re.compile(r"^#\s*待定标题\s*$")
RE_IMAGE_REF = re.compile(r"图(\d+)")


def _strip_structural_prefixes(line: str) -> str:
    text = line
    while True:
        updated = RE_PREFIX.sub("", text, count=1)
        if updated == text:
            break
        text = updated
    if text.startswith("\u3000\u3000"):
        text = text[2:]
    return text


def _normalize_inline(segment: str) -> str:
    # Strip markdown image/link URLs while keeping visible text in place.
    text = RE_IMAGE.sub(r"\1", segment)
    text = RE_LINK.sub(r"\1", text)
    # Replace inline code spans with ASCII token so spaces inside code are ignored
    # while spaces between CJK and inline code remain detectable.
    text = RE_INLINE_CODE.sub("CODE", text)
    # Unwrap bold/italic/strikethrough delimiters so spaces between CJK and *English* are caught.
    prev = None
    while prev != text:
        prev = text
        text = RE_EMPH_DOUBLE.sub(r"\2", text)
        text = RE_EMPH_SINGLE.sub(r"\1", text)
    return text


def _split_table_cells(line: str) -> list[str] | None:
    stripped = line.strip()
    if not (stripped.startswith("|") and stripped.endswith("|") and stripped.count("|") >= 2):
        return None
    parts = re.split(r"(?<!\\)\|", stripped[1:-1])
    return [cell.strip() for cell in parts]


def _check_segment(segment: str, line_no: int, findings: list[dict]) -> None:
    if not segment:
        return

    if RE_BAD_WS.search(segment):
        findings.append(
            {
                "level": "error",
                "code": "invisible-space",
                "line": line_no,
                "message": "包含不可见异常空白字符（如 &nbsp; 或零宽字符）。",
                "snippet": segment[:80],
            }
        )

    if RE_MID_FULLWIDTH_SPACE.search(segment):
        findings.append(
            {
                "level": "error",
                "code": "midline-fullwidth-space",
                "line": line_no,
                "message": "行内存在全角空格（仅允许段首两个全角空格缩进）。",
                "snippet": segment[:80],
            }
        )

    normalized = _normalize_inline(segment)

    if RE_CJK_ASCII_SPACE.search(normalized):
        findings.append(
            {
                "level": "error",
                "code": "cjk-ascii-space",
                "line": line_no,
                "message": "中文与英文、数字或行内代码之间存在多余空格。",
                "snippet": segment[:80],
            }
        )

    if RE_CJK_CJK_SPACE.search(normalized):
        findings.append(
            {
                "level": "error",
                "code": "cjk-cjk-space",
                "line": line_no,
                "message": "汉字之间存在异常空格。",
                "snippet": segment[:80],
            }
        )

    if RE_CJK_PUNCT_SPACE.search(normalized):
        findings.append(
            {
                "level": "error",
                "code": "cjk-punct-space",
                "line": line_no,
                "message": "汉字与中文标点之间存在异常空格。",
                "snippet": segment[:80],
            }
        )

    if RE_MULTI_SPACE.search(normalized):
        findings.append(
            {
                "level": "error",
                "code": "multi-space",
                "line": line_no,
                "message": "行内存在连续多个空格或制表符。",
                "snippet": segment[:80],
            }
        )

    if RE_TODO.search(segment):
        findings.append(
            {
                "level": "warning",
                "code": "editorial-marker",
                "line": line_no,
                "message": "发现可能未完成的编辑占位标记，请确认是否已处理。",
                "snippet": segment[:80],
            }
        )


def check(source: Path) -> dict:
    if source.suffix.lower() not in {".md", ".markdown"}:
        raise ValueError("仅支持 Markdown 文稿（.md / .markdown）。")

    raw = source.read_text(encoding="utf-8")
    if not raw.strip():
        return {
            "findings": [
                {
                    "level": "error",
                    "code": "empty-draft",
                    "line": 1,
                    "message": "文稿为空。",
                    "snippet": "",
                }
            ],
            "image_refs": [],
        }

    findings: list[dict] = []
    image_refs: set[int] = set()
    in_fence = False
    fence_marker = ""
    in_comment = False
    lines = raw.splitlines()
    in_frontmatter = len(lines) > 0 and lines[0].strip() == "---"

    for idx, raw_line in enumerate(lines, start=1):
        if in_frontmatter:
            if idx > 1 and raw_line.strip() == "---":
                in_frontmatter = False
            continue

        fence_match = RE_FENCE.match(raw_line)
        if fence_match:
            marker = fence_match.group(1)
            if not in_fence:
                in_fence = True
                fence_marker = marker
            elif marker == fence_marker:
                in_fence = False
                fence_marker = ""
            continue
        if in_fence:
            continue

        line = raw_line
        if in_comment:
            if "-->" in line:
                line = line.split("-->", 1)[1]
                in_comment = False
            else:
                continue
        while "<!--" in line:
            before, rest = line.split("<!--", 1)
            if "-->" in rest:
                after = rest.split("-->", 1)[1]
                line = before + after
            else:
                line = before
                in_comment = True
                break

        if not line.strip() or RE_HR.match(line) or RE_TABLE_SEP.match(line):
            continue

        if RE_PLACEHOLDER_TITLE.match(line.strip()):
            findings.append(
                {
                    "level": "warning",
                    "code": "placeholder-title",
                    "line": idx,
                    "message": "标题仍为模板占位「待定标题」。",
                    "snippet": line.strip(),
                }
            )
            continue

        for match in RE_IMAGE_REF.finditer(line):
            image_refs.add(int(match.group(1)))

        cells = _split_table_cells(line)
        if cells is not None:
            for cell in cells:
                _check_segment(cell, idx, findings)
            continue

        body = _strip_structural_prefixes(line)
        if body != body.rstrip(" \t"):
            findings.append(
                {
                    "level": "warning",
                    "code": "trailing-space",
                    "line": idx,
                    "message": "行尾存在多余空格。",
                    "snippet": body.strip()[:80],
                }
            )
            body = body.rstrip(" \t")

        _check_segment(body, idx, findings)

    return {
        "findings": findings,
        "image_refs": sorted(image_refs),
    }


def main() -> int:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("draft", type=Path, help="待检查的 Markdown 文稿路径")
    args = cli.parse_args()
    try:
        result = check(args.draft)
    except (OSError, UnicodeError, ValueError) as exc:
        print(json.dumps({"input_error": str(exc)}, ensure_ascii=False))
        return 2
    result["file"] = str(args.draft)
    result["scope"] = "检查中英文/数字/行内代码多余空格、行内异常空格、不可见空白与未完成标记；不检查事实、标题字数或版式。"
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(any(item["level"] == "error" for item in result["findings"]))


if __name__ == "__main__":
    raise SystemExit(main())

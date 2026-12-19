#!/usr/bin/env python3
"""Read-only checks for Markdown drafts: spacing, stray spaces, placeholders, and wording lexicon."""

from __future__ import annotations

import argparse
import json
import re
import tomllib
from dataclasses import dataclass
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
RE_INLINE_ALLOW = re.compile(r"<!--\s*allow\s*:\s*([^>]+?)\s*-->")

RE_PRIVACY_LOCAL_PATH = re.compile(r"(?:/Users/[A-Za-z0-9._-]+/|(?i:[A-Z]:\\Users\\[A-Za-z0-9._-]+\\))")
RE_PRIVACY_LOCAL_PORT = re.compile(
    r"(?:(?:127\.0\.0\.1|localhost):(?:7890|7891|7897|1080|1087|6152|6153|8118|9090)\b|\b7897\b)"
)
RE_PRIVACY_SECRET = re.compile(
    r"\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}|ghp_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{20,})\b"
)
IMAGE_SUFFIXES = {".png", ".jpg", ".jpeg", ".webp", ".gif"}

DEFAULT_LEXICON_PATH = Path(__file__).resolve().parent.parent / "references" / "wording-lexicon.toml"


@dataclass(frozen=True)
class LexiconRule:
    match: str
    compiled: re.Pattern[str]
    suggest: tuple[str, ...]
    level: str
    allow_in: tuple[str, ...]
    reason: str


def load_lexicon(lexicon_path: Path | None = None, *, explicit: bool = False) -> list[LexiconRule]:
    path = lexicon_path if lexicon_path is not None else DEFAULT_LEXICON_PATH
    if not path.exists():
        if explicit:
            raise ValueError(f"词表文件不存在：{path}")
        return []

    try:
        data = tomllib.loads(path.read_text(encoding="utf-8"))
    except tomllib.TOMLDecodeError as exc:
        raise ValueError(f"词表 TOML 解析失败（{path}）：{exc}") from exc

    raw_rules = data.get("rules", [])
    if not isinstance(raw_rules, list):
        raise ValueError(f"词表格式错误（{path}）：rules 必须为数组。")

    rules: list[LexiconRule] = []
    for idx, entry in enumerate(raw_rules, start=1):
        if not isinstance(entry, dict):
            raise ValueError(f"词表第 {idx} 条规则必须为表对象。")
        match = entry.get("match")
        if not isinstance(match, str) or not match:
            raise ValueError(f"词表第 {idx} 条规则缺少非空字符串字段 match。")

        level = entry.get("level", "error")
        if level not in {"error", "warning"}:
            raise ValueError(f"词表第 {idx} 条规则的 level 仅支持 error 或 warning：{level!r}")

        use_regex = entry.get("regex", False)
        if not isinstance(use_regex, bool):
            raise ValueError(f"词表第 {idx} 条规则的 regex 必须为布尔值。")
        try:
            compiled = re.compile(match if use_regex else re.escape(match))
        except re.error as exc:
            raise ValueError(f"词表第 {idx} 条规则的正则无效（{match!r}）：{exc}") from exc

        raw_suggest = entry.get("suggest", [])
        if isinstance(raw_suggest, str):
            suggest = (raw_suggest,) if raw_suggest else ()
        elif isinstance(raw_suggest, list) and all(isinstance(s, str) and s for s in raw_suggest):
            suggest = tuple(raw_suggest)
        else:
            raise ValueError(f"词表第 {idx} 条规则的 suggest 必须为非空字符串列表。")

        raw_allow_in = entry.get("allow_in", [])
        if not isinstance(raw_allow_in, list) or not all(isinstance(s, str) and s for s in raw_allow_in):
            raise ValueError(f"词表第 {idx} 条规则的 allow_in 必须为非空字符串列表。")

        reason = entry.get("reason", "")
        if not isinstance(reason, str):
            raise ValueError(f"词表第 {idx} 条规则的 reason 必须为字符串。")

        rules.append(
            LexiconRule(
                match=match,
                compiled=compiled,
                suggest=suggest,
                level=level,
                allow_in=tuple(raw_allow_in),
                reason=reason,
            )
        )
    return rules


def _extract_inline_allows(line: str) -> set[str]:
    allowed: set[str] = set()
    for match in RE_INLINE_ALLOW.finditer(line):
        for item in re.split(r"[,，、;；]+", match.group(1)):
            term = item.strip()
            if term:
                allowed.add(term)
    return allowed


def _is_covered_by_allow_in(text: str, start: int, end: int, allow_in: tuple[str, ...]) -> bool:
    for phrase in allow_in:
        search_from = 0
        while True:
            pos = text.find(phrase, search_from)
            if pos == -1:
                break
            if pos <= start and end <= pos + len(phrase):
                return True
            search_from = pos + 1
    return False


def _check_lexicon(
    normalized: str,
    raw_segment: str,
    line_no: int,
    rules: list[LexiconRule],
    allowed_terms: set[str],
    findings: list[dict],
) -> None:
    if not rules:
        return
    for rule in rules:
        if rule.match in allowed_terms:
            continue
        matched_hits: list[str] = []
        for m in rule.compiled.finditer(normalized):
            hit = m.group(0)
            if not hit or hit in allowed_terms:
                continue
            if rule.allow_in and _is_covered_by_allow_in(normalized, m.start(), m.end(), rule.allow_in):
                continue
            if hit not in matched_hits:
                matched_hits.append(hit)
        if not matched_hits:
            continue

        hit_label = "、".join(f"「{h}」" for h in matched_hits)
        parts = [f"命中用词规则{hit_label}"]
        if rule.suggest:
            parts.append("建议改为：" + " / ".join(f"「{s}」" for s in rule.suggest))
        message = "，".join(parts)
        if rule.reason:
            message += f"（{rule.reason}）"
        else:
            message += "。"

        finding = {
            "level": rule.level,
            "code": "wording-preference",
            "line": line_no,
            "matched": matched_hits[0] if len(matched_hits) == 1 else matched_hits,
            "message": message,
            "snippet": raw_segment[:80],
        }
        if rule.suggest:
            finding["suggest"] = list(rule.suggest)
        findings.append(finding)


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


def _is_placeholder_secret(token: str) -> bool:
    body = re.sub(r"^(?:sk-(?:proj-|ant-)?|ghp_|AIza)", "", token)
    return len(set(body.lower())) <= 3 or "example" in body.lower() or "your" in body.lower()


def _check_privacy(raw_line: str, line_no: int, allowed_terms: set[str], findings: list[dict]) -> None:
    if "privacy" in allowed_terms:
        return
    clean_line = RE_INLINE_ALLOW.sub("", raw_line)

    m_path = RE_PRIVACY_LOCAL_PATH.search(clean_line)
    if m_path:
        hit = m_path.group(0)
        if hit not in allowed_terms and hit.rstrip("/\\") not in allowed_terms:
            findings.append(
                {
                    "level": "error",
                    "code": "privacy-local-path",
                    "line": line_no,
                    "matched": hit,
                    "message": f"包含本机用户绝对路径「{hit}」，请脱敏为 ~/ 或通用占位路径。",
                    "snippet": clean_line.strip()[:80],
                }
            )

    m_secret = RE_PRIVACY_SECRET.search(clean_line)
    if m_secret:
        hit = m_secret.group(0)
        if hit not in allowed_terms and not _is_placeholder_secret(hit):
            findings.append(
                {
                    "level": "error",
                    "code": "privacy-secret-token",
                    "line": line_no,
                    "matched": hit[:12] + "...",
                    "message": "疑似包含真实 API Key / Token，请脱敏为占位符。",
                    "snippet": clean_line.strip()[:80],
                }
            )

    m_port = RE_PRIVACY_LOCAL_PORT.search(clean_line)
    if m_port:
        hit = m_port.group(0)
        if hit not in allowed_terms:
            findings.append(
                {
                    "level": "warning",
                    "code": "privacy-local-port",
                    "line": line_no,
                    "matched": hit,
                    "message": f"包含常见本机代理地址或端口「{hit}」，请确认是否需要脱敏为占位端口。",
                    "snippet": clean_line.strip()[:80],
                }
            )


def _check_segment(
    segment: str,
    line_no: int,
    findings: list[dict],
    lexicon_rules: list[LexiconRule] | None = None,
    allowed_terms: set[str] | None = None,
) -> None:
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

    if lexicon_rules:
        _check_lexicon(
            normalized,
            segment,
            line_no,
            lexicon_rules,
            allowed_terms or set(),
            findings,
        )


def check(source: Path, lexicon_path: Path | None = None) -> dict:
    if source.suffix.lower() not in {".md", ".markdown"}:
        raise ValueError("仅支持 Markdown 文稿（.md / .markdown）。")

    lexicon_rules = load_lexicon(lexicon_path, explicit=lexicon_path is not None)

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
    body_image_refs: set[int] = set()
    has_body_section = False
    in_body_section = False
    in_fence = False
    fence_marker = ""
    in_comment = False
    in_table = False
    reported_wide_table = False
    lines = raw.splitlines()
    in_frontmatter = len(lines) > 0 and lines[0].strip() == "---"

    for idx, raw_line in enumerate(lines, start=1):
        if in_frontmatter:
            if idx > 1 and raw_line.strip() == "---":
                in_frontmatter = False
            continue

        line_allowed = _extract_inline_allows(raw_line) if not in_comment else set()

        fence_match = RE_FENCE.match(raw_line)
        if fence_match:
            in_table = False
            reported_wide_table = False
            marker = fence_match.group(1)
            if not in_fence:
                in_fence = True
                fence_marker = marker
            elif marker == fence_marker:
                in_fence = False
                fence_marker = ""
            continue
        if in_fence:
            _check_privacy(raw_line, idx, line_allowed, findings)
            continue

        line = raw_line
        allowed_terms = line_allowed
        if in_comment:
            if "-->" in line:
                line = line.split("-->", 1)[1]
                in_comment = False
            else:
                continue
        had_trailing_space = raw_line != raw_line.rstrip(" \t")
        stripped_comment = False
        while "<!--" in line:
            before, rest = line.split("<!--", 1)
            stripped_comment = True
            if "-->" in rest:
                after = rest.split("-->", 1)[1]
                line = before + after
            else:
                line = before
                in_comment = True
                break
        if stripped_comment and not had_trailing_space:
            line = line.rstrip(" \t")

        if not line.strip() or RE_HR.match(line) or RE_TABLE_SEP.match(line):
            if not line.strip() or RE_HR.match(line):
                in_table = False
                reported_wide_table = False
            continue

        _check_privacy(raw_line, idx, allowed_terms, findings)

        if RE_PLACEHOLDER_TITLE.match(line.strip()):
            in_table = False
            reported_wide_table = False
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

        stripped = line.strip()
        if stripped.startswith("## "):
            if stripped == "## 正文":
                has_body_section = True
                in_body_section = True
            else:
                in_body_section = False

        for match in RE_IMAGE_REF.finditer(line):
            ref_num = int(match.group(1))
            image_refs.add(ref_num)
            if in_body_section:
                body_image_refs.add(ref_num)

        cells = _split_table_cells(line)
        if cells is not None:
            if not in_table:
                in_table = True
                reported_wide_table = False
            if len(cells) > 3 and not reported_wide_table:
                reported_wide_table = True
                findings.append(
                    {
                        "level": "warning",
                        "code": "wide-table",
                        "line": idx,
                        "message": f"表格共 {len(cells)} 列（建议 ≤3 列），手机端易挤断行，请确认是否需精简或改用卡片。",
                        "snippet": line.strip()[:80],
                    }
                )
            for cell in cells:
                _check_segment(cell, idx, findings, lexicon_rules, allowed_terms)
            continue

        in_table = False
        reported_wide_table = False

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

        _check_segment(body, idx, findings, lexicon_rules, allowed_terms)

    sorted_refs = sorted(image_refs)
    checked_refs = sorted(body_image_refs) if has_body_section else sorted_refs
    if checked_refs and "image-posts" in source.resolve().parts:
        images_dir = source.resolve().parent / "images"
        if images_dir.is_dir():
            image_files = [
                p for p in images_dir.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES
            ]
            if image_files and checked_refs[-1] > len(image_files):
                findings.append(
                    {
                        "level": "error",
                        "code": "missing-image-ref",
                        "line": 1,
                        "message": f"正文引用了图{checked_refs[-1]}，但同目录 images/ 仅检测到 {len(image_files)} 张图片，请核对图号。",
                        "snippet": f"image_refs={checked_refs}",
                    }
                )

    return {
        "findings": findings,
        "image_refs": sorted_refs,
    }


def main() -> int:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("draft", type=Path, help="待检查的 Markdown 文稿路径")
    cli.add_argument(
        "--lexicon",
        type=Path,
        default=None,
        help="可选，自定义用词偏好词表 TOML 路径（默认读取 references/wording-lexicon.toml）",
    )
    args = cli.parse_args()
    try:
        result = check(args.draft, lexicon_path=args.lexicon)
    except (OSError, UnicodeError, ValueError) as exc:
        print(json.dumps({"input_error": str(exc)}, ensure_ascii=False))
        return 2
    result["file"] = str(args.draft)
    result["scope"] = "检查空格、不可见空白、未完成标记、个人用词词表、隐私脱敏（路径/端口/密钥）、宽表格提醒与贴图图号越界；不检查字数、事实或版式。"
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return int(any(item["level"] == "error" for item in result["findings"]))


if __name__ == "__main__":
    raise SystemExit(main())

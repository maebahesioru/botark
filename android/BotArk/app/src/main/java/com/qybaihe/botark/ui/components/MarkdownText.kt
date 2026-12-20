package com.qybaihe.botark.ui.components

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle

/** Lightweight Markdown → AnnotatedString renderer for chat bubbles (headings, bold, italic, code, lists, links). */
private val inlineRegex = Regex("(\\*\\*[^*\\n]+\\*\\*|`[^`\\n]+`|\\*[^*\\n]+\\*|\\[[^\\]\\n]+\\]\\([^)\\n]+\\))")

fun renderMarkdown(raw: String): AnnotatedString = buildAnnotatedString {
    val lines = raw.replace("\r\n", "\n").split('\n')
    var inCode = false
    var codeLines = mutableListOf<String>()
    fun flushCode() {
        if (codeLines.isEmpty()) return
        val block = codeLines.joinToString("\n")
        withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(block) }
        codeLines = mutableListOf()
        append('\n')
    }
    fun appendInline(text: String) {
        var last = 0
        for (m in inlineRegex.findAll(text)) {
            if (m.range.first > last) append(text.substring(last, m.range.first))
            val tok = m.value
            when {
                tok.startsWith("**") && tok.endsWith("**") ->
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) { append(tok.substring(2, tok.length - 2)) }
                tok.startsWith("`") && tok.endsWith("`") ->
                    withStyle(SpanStyle(fontFamily = FontFamily.Monospace)) { append(tok.substring(1, tok.length - 1)) }
                tok.startsWith("*") && tok.endsWith("*") ->
                    withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { append(tok.substring(1, tok.length - 1)) }
                tok.startsWith("[") && tok.contains("](") -> {
                    val close = tok.indexOf("](")
                    val label = tok.substring(1, close)
                    val url = tok.substring(close + 2, tok.length - 1)
                    withStyle(SpanStyle(textDecoration = TextDecoration.Underline)) { append(label) }
                    if (label != url) append(" ($url)")
                }
                else -> append(tok)
            }
            last = m.range.last + 1
        }
        if (last < text.length) append(text.substring(last))
    }

    for (line in lines) {
        val trimmed = line.trimStart()
        if (trimmed.startsWith("```")) {
            if (inCode) {
                flushCode()
                inCode = false
            } else {
                inCode = true
            }
            continue
        }
        if (inCode) {
            codeLines.add(line)
            continue
        }
        if (trimmed.startsWith("#")) {
            val heading = trimmed.trimStart('#').trimStart()
            withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { appendInline(heading) }
            append('\n')
            continue
        }
        val bullet = trimmed.startsWith("- ") || trimmed.startsWith("* ") || trimmed.startsWith("+ ")
        if (bullet) {
            append("• ")
            appendInline(trimmed.substring(2))
        } else {
            appendInline(line)
        }
        append('\n')
    }
    if (inCode) flushCode()
}

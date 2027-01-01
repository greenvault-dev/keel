package dev.keel.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class KeelThemeTest {
    /** The iOS tests read the same file and compare it the same way. */
    private fun sharedTheme() =
        JSONObject(File("../../examples/native-comparison/shared/passage.json").readText()).getJSONObject("themes")

    private fun hex(color: Color) = "#%06x".format(color.toArgb() and 0xFFFFFF)
    private fun JSONObject.strings() = keys().asSequence().associateWith { getString(it) }

    @Test fun readsEveryValueOfTheSharedTheme() {
        val source = sharedTheme()
        val theme = KeelTheme.from(source)
        for ((mode, tokens) in listOf("light" to theme.light, "dark" to theme.dark)) {
            val raw = source.getJSONObject(mode)
            val read = with(tokens.colors) {
                mapOf("bg" to bg, "bg-raised" to raised, "bg-elevated" to elevated, "bg-inset" to inset, "fg" to fg,
                    "fg-muted" to muted, "fg-subtle" to subtle, "line" to line, "line-strong" to lineStrong,
                    "accent" to accent, "accent-fill" to accentFill, "accent-ink" to accentInk, "accent-soft" to accentSoft,
                    "focus" to focus, "scrim" to scrim, "selection" to selection)
            }
            assertEquals(mode, raw.getJSONObject("colors").strings(), read.mapValues { hex(it.value) })
            val tones = with(tokens.status) {
                mapOf("neutral" to neutral, "success" to success, "warning" to warning, "danger" to danger, "info" to info)
            }
            for ((name, tone) in tones) {
                val found = mapOf("fg" to tone.fg, "fill" to tone.fill, "ink" to tone.ink, "soft" to tone.soft)
                assertEquals(name, raw.getJSONObject("status").getJSONObject(name).strings(), found.mapValues { hex(it.value) })
            }
            val space = raw.getJSONObject("space")
            for (step in space.keys()) assertEquals(space.getDouble(step).toFloat(), tokens.gap(step.toInt()).value)
            assertEquals(raw.getJSONObject("radius").getDouble("card").toFloat(), tokens.radius.card.value)
            assertEquals(raw.getJSONObject("size").getDouble("controlLg").toFloat(), tokens.size.controlLg.value)
        }
    }

    @Test fun rejectsAnUnknownVersionAndABrokenColor() {
        assertThrows(IllegalArgumentException::class.java) { KeelTheme.from(sharedTheme().put("version", 2)) }
        for (bad in listOf("#12345", "#+12345")) assertThrows(IllegalArgumentException::class.java) { parseColor(bad) }
    }
}

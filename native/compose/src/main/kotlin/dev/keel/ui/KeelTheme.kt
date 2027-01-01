package dev.keel.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import org.json.JSONObject

/** The light and dark values of one theme, read from the file `keel-studio native` writes. */
@Immutable
class KeelTheme private constructor(val id: String, val light: KeelTokens, val dark: KeelTokens) {
    companion object {
        fun parse(json: String) = from(JSONObject(json))

        fun from(data: JSONObject): KeelTheme {
            val version = data.getInt("version")
            require(version == 1) { "Unknown theme version $version" }
            return KeelTheme(data.getString("id"), KeelTokens(data.getJSONObject("light")), KeelTokens(data.getJSONObject("dark")))
        }
    }
}

/** Theme values of one mode. */
@Immutable
class KeelTokens internal constructor(data: JSONObject) {
    val colors = Colors(data.getJSONObject("colors"))
    val status = data.getJSONObject("status").run {
        Status(tone("neutral"), tone("success"), tone("warning"), tone("danger"), tone("info"))
    }
    val radius = data.getJSONObject("radius").run {
        Radius(dp("inline"), dp("control"), dp("field"), dp("row"), dp("card"), dp("surface"), dp("pill"))
    }
    val size = data.getJSONObject("size").run { Size(dp("controlSm"), dp("controlMd"), dp("controlLg"), dp("row")) }
    private val space = data.getJSONObject("space").run { keys().asSequence().associate { it.toInt() to dp(it) } }
    internal val type = data.getJSONObject("text").run {
        Typography(
            titleLarge = style("title2"), titleMedium = style("headline"), bodyLarge = style("body"),
            bodyMedium = style("callout"), bodySmall = style("footnote"), labelLarge = style("label"), labelSmall = style("caption"),
        )
    }

    /** A step of the spacing scale. Use the steps the theme defines: 0 to 6, 8, 10, 12 and 16. */
    fun gap(step: Int): Dp = requireNotNull(space[step]) { "The spacing scale has no step $step" }

    @Immutable
    class Colors internal constructor(data: JSONObject) {
        val bg = data.color("bg")
        val raised = data.color("bg-raised")
        val elevated = data.color("bg-elevated")
        val inset = data.color("bg-inset")
        val fg = data.color("fg")
        val muted = data.color("fg-muted")
        val subtle = data.color("fg-subtle")
        val line = data.color("line")
        val lineStrong = data.color("line-strong")
        val accent = data.color("accent")
        val accentFill = data.color("accent-fill")
        val accentInk = data.color("accent-ink")
        val accentSoft = data.color("accent-soft")
        val focus = data.color("focus")
        val scrim = data.color("scrim")
        val selection = data.color("selection")
    }

    @Immutable
    class Tone(val fg: Color, val fill: Color, val ink: Color, val soft: Color)

    @Immutable
    class Status(val neutral: Tone, val success: Tone, val warning: Tone, val danger: Tone, val info: Tone)

    @Immutable
    class Radius(val inline: Dp, val control: Dp, val field: Dp, val row: Dp, val card: Dp, val surface: Dp, val pill: Dp)

    @Immutable
    class Size(val controlSm: Dp, val controlMd: Dp, val controlLg: Dp, val row: Dp)
}

private val hex = Regex("#[0-9a-fA-F]{6}")
internal fun parseColor(value: String): Color {
    require(hex.matches(value)) { "Expected #rrggbb, found $value" }
    return Color(0xFF000000 or value.drop(1).toLong(16))
}

private fun JSONObject.color(key: String) = parseColor(getString(key))
private fun JSONObject.dp(key: String) = getDouble(key).dp
private fun JSONObject.tone(key: String) = getJSONObject(key).run {
    KeelTokens.Tone(color("fg"), color("fill"), color("ink"), color("soft"))
}
private fun JSONObject.style(key: String) = getJSONObject(key).run {
    TextStyle(
        fontSize = getDouble("fontSize").sp, lineHeight = getDouble("lineHeight").sp,
        fontWeight = FontWeight(getString("fontWeight").toInt()),
    )
}

private val LocalKeelTokens = staticCompositionLocalOf<KeelTokens> { error("Wrap Keel controls in KeelTheme") }

/** The values of the nearest [KeelTheme] composable. */
val keelTokens: KeelTokens
    @Composable @ReadOnlyComposable get() = LocalKeelTokens.current

/** Supplies the theme to Keel and Material controls. Apply it once at the root. */
@Composable
fun KeelTheme(theme: KeelTheme, dark: Boolean = isSystemInDarkTheme(), content: @Composable () -> Unit) {
    val tokens = if (dark) theme.dark else theme.light
    val scheme = remember(tokens) { tokens.scheme(dark) }
    val shapes = remember(tokens) {
        with(tokens.radius) {
            Shapes(RoundedCornerShape(inline), RoundedCornerShape(row), RoundedCornerShape(field), RoundedCornerShape(card), RoundedCornerShape(surface))
        }
    }
    CompositionLocalProvider(LocalKeelTokens provides tokens) {
        MaterialTheme(scheme, shapes, tokens.type, content)
    }
}

private fun KeelTokens.scheme(dark: Boolean) = (if (dark) darkColorScheme() else lightColorScheme()).copy(
    primary = colors.accent, onPrimary = colors.accentInk,
    primaryContainer = colors.accentSoft, onPrimaryContainer = colors.accent,
    background = colors.bg, onBackground = colors.fg,
    surface = colors.raised, onSurface = colors.fg,
    surfaceContainer = colors.elevated, surfaceContainerHigh = colors.elevated,
    surfaceVariant = colors.inset, onSurfaceVariant = colors.muted,
    outline = colors.lineStrong, outlineVariant = colors.line, scrim = colors.scrim,
    inverseSurface = colors.fg, inverseOnSurface = colors.bg,
    error = status.danger.fg, onError = colors.raised,
    errorContainer = status.danger.soft, onErrorContainer = status.danger.fg,
)

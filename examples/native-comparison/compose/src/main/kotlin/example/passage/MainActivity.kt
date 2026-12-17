package example.passage

import android.database.ContentObserver
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings.Global
import androidx.activity.ComponentActivity
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.createLifecycleAwareWindowRecomposer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.toColorInt
import androidx.core.view.WindowCompat
import org.json.JSONObject

class MainActivity : ComponentActivity() {
    private val passage by viewModels<Passage>()

    // Keep platform animation settings live even when the app has its own override.
    private val motion = object : MotionDurationScale {
        var reduced by mutableStateOf(false)
        var system by mutableFloatStateOf(1f)
        override val scaleFactor get() = if (reduced) 0f else system
    }
    private val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
        override fun onChange(selfChange: Boolean) {
            motion.system = Global.getFloat(contentResolver, Global.ANIMATOR_DURATION_SCALE, 1f)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        contentResolver.registerContentObserver(Global.getUriFor(Global.ANIMATOR_DURATION_SCALE), false, observer)
        observer.onChange(false)
        val root = ComposeView(this)
        root.setParentCompositionContext(root.createLifecycleAwareWindowRecomposer(motion, lifecycle))
        setContentView(root)
        root.setContent {
            val systemDark = isSystemInDarkTheme()
            var dark by rememberSaveable { mutableStateOf(systemDark) }
            var reduced by rememberSaveable { mutableStateOf(false) }
            SideEffect {
                motion.reduced = reduced
                WindowCompat.getInsetsController(window, root).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            Paper(passage.fixture.themes, dark) {
                Conversation(passage, dark, { dark = !dark }, reduced, { reduced = !reduced })
            }
        }
    }

    override fun onDestroy() {
        contentResolver.unregisterContentObserver(observer)
        super.onDestroy()
    }
}

private val LocalSpacing = staticCompositionLocalOf<JSONObject> { error("Missing Paper tokens") }
@Composable fun gap(step: Int) = LocalSpacing.current.getInt(step.toString()).dp

@Composable
private fun Paper(themes: JSONObject, dark: Boolean, content: @Composable () -> Unit) {
    val theme = themes.getJSONObject(if (dark) "dark" else "light")
    val scheme = remember(theme) {
        fun color(key: String) = Color(theme.getJSONObject("colors").getString(key).toColorInt())
        (if (dark) darkColorScheme() else lightColorScheme()).copy(
            primary = color("accent"), onPrimary = color("accent-ink"),
            primaryContainer = color("accent-soft"), onPrimaryContainer = color("accent"),
            background = color("bg"), onBackground = color("fg"),
            surface = color("bg-raised"), onSurface = color("fg"),
            surfaceContainer = color("bg-elevated"), surfaceContainerHigh = color("bg-elevated"),
            surfaceVariant = color("bg-inset"), onSurfaceVariant = color("fg-muted"),
            outline = color("line-strong"), outlineVariant = color("line"), scrim = color("scrim"),
            inverseSurface = color("fg"), inverseOnSurface = color("bg")
        )
    }
    val typography = remember(theme) {
        fun style(key: String) = theme.getJSONObject("text").getJSONObject(key).run {
            TextStyle(fontSize = getInt("fontSize").sp, lineHeight = getInt("lineHeight").sp,
                fontWeight = FontWeight(getString("fontWeight").toInt()))
        }
        Typography(titleLarge = style("title2"), titleMedium = style("headline"),
            bodyLarge = style("body"), bodyMedium = style("callout"), bodySmall = style("footnote"),
            labelLarge = style("label"), labelSmall = style("caption"))
    }
    val shapes = remember(theme) {
        fun shape(key: String) = RoundedCornerShape(theme.getJSONObject("radius").getInt(key).dp)
        Shapes(extraSmall = shape("inline"), small = shape("row"), medium = shape("field"),
            large = shape("card"), extraLarge = shape("surface"))
    }
    CompositionLocalProvider(LocalSpacing provides theme.getJSONObject("space")) {
        MaterialTheme(scheme, shapes, typography, content)
    }
}

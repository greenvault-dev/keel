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
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.platform.ComposeView
import androidx.compose.ui.platform.createLifecycleAwareWindowRecomposer
import androidx.core.view.WindowCompat
import dev.keel.ui.KeelTheme
import dev.keel.ui.keelTokens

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
            KeelTheme(passage.fixture.theme, dark) {
                Conversation(passage, dark, { dark = !dark }, reduced, { reduced = !reduced })
            }
        }
    }

    override fun onDestroy() {
        contentResolver.unregisterContentObserver(observer)
        super.onDestroy()
    }
}

@Composable fun gap(step: Int) = keelTokens.gap(step)

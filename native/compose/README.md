# Keel UI for Jetpack Compose

Add this Android library as a local Gradle module in a Compose project with Android API 26 or higher. The [example build](../../examples/native-comparison/compose/build.gradle.kts) supplies Android Gradle Plugin 9.2.0 and Compose compiler plugin 2.2.10 from its root project. Use its [settings](../../examples/native-comparison/compose/settings.gradle.kts) as a template for including `:keel-compose`, point the project directory at this folder and add `implementation(project(":keel-compose"))` in the app. The module supplies the Compose BOM and Foundation. The app supplies its own theme.

```kotlin
import androidx.compose.foundation.background
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.Dp
import dev.keel.ui.*

data class Entry(val id: String, val text: String)

@Composable
fun Timeline(entries: List<Entry>, revealWidth: Dp, reply: (String) -> Unit) {
    val viewport = rememberTranscriptState<String>()
    Transcript(entries, key = { it.id }, state = viewport) { entry ->
        val action = TranscriptAction("reply", "Reply") { reply(entry.id) }
        TranscriptRowActions(
            menuLabel = "Actions",
            revealWidth = revealWidth,
            swipeRight = action,
            foreground = Modifier.background(MaterialTheme.colorScheme.surface),
            reveal = { Text(action.label) }
        ) { target ->
            Text(entry.text, target)
        }
    }
}
```

Pass a bounded height, an oldest-first list and unique, stable keys supported by Android's Bundle. Supply new snapshots when entries change and keep the same key while a row grows. The optional `history` slot sits above the oldest row. The host owns insets, input, labels and outcomes.

The viewport follows the newest row until the reader scrolls back. It anchors a visible row across inserts and moves, tries a surviving visible neighbour if that row disappears and resumes following after an empty list. Use `viewport.atEnd` to show a return control and `viewport.requestLatest()` to return, including when sending. `viewport.requestItem(id)` returns false for an unknown ID. Accepted requests resolve by ID on the next update.

Give each operation on a row a distinct ID, including inverse operations. Physical `swipeRight` and `swipeLeft` actions also appear alongside `menuActions` in the tap and long-press menu and in accessibility actions. The `menuLabel` describes the tap action and names the menu pane for accessibility. The optional `menuTitle` adds a visible heading. Apply `target` to the actionable surface. Supply `menuOpenModifier` to mark that surface while its menu is open. The decorative reveal sits behind the opaque foreground. See the [app integration](../../examples/native-comparison/compose/README.md) for a complete example.

Run the pure checks with Kotlin 2.2.10 from this directory. The Android app's debug build compiles both modules.

```sh
kotlinc src/main/kotlin/dev/keel/ui/TranscriptIndex.kt src/main/kotlin/dev/keel/ui/TranscriptAction.kt test/TranscriptTest.kt -d build/checks.jar
kotlin -classpath build/checks.jar dev.keel.ui.TranscriptTestKt
```

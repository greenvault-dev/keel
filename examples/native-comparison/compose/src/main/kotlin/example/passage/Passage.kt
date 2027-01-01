package example.passage

import android.app.Application
import androidx.compose.runtime.*
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import dev.keel.ui.KeelTheme
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONObject

data class Message(val id: Int, val author: String, val text: String, val quote: Quote? = null)
data class Quote(val id: Int, val author: String, val text: String)
data class Action(val label: String, val outcome: String)

class Fixture(data: JSONObject) {
    init { require(data.getInt("version") == 1) }

    val title = data.getString("title")
    val count = data.getInt("count")
    val pageSize = data.getInt("pageSize")
    val theme = KeelTheme.from(data.getJSONObject("themes"))
    val approvalTitle = data.getJSONObject("approval").getString("title")
    val approvalDetail = data.getJSONObject("approval").getString("detail")
    val reply = data.getJSONObject("reply")
    private val templates = data.getJSONArray("templates")
    private val actions = data.getJSONObject("actions")
    private fun action(key: String) = actions.getJSONObject(key).run {
        Action(getString("label"), getString("outcome"))
    }

    val save = action("save")
    val unsave = action("unsave")
    val approve = action("approve")
    val decline = action("decline")
    val send = action("send")
    val older = action("older")
    val stream = action("stream")

    fun history(id: Int) = templates.getJSONObject(Math.floorMod(id, templates.length())).run {
        Message(id, getString("author"), getString("text"))
    }
}

class Passage(app: Application) : AndroidViewModel(app) {
    val fixture = Fixture(JSONObject(app.assets.open("passage.json").bufferedReader().use { it.readText() }))

    // Keep only chronological IDs for history. Resolve the visible message bodies on demand.
    private var historyCount by mutableIntStateOf(fixture.count)
    private val additions = mutableStateListOf<Message>()
    val count get() = historyCount + additions.size
    fun id(index: Int) = fixture.count - historyCount + index
    fun message(id: Int): Message {
        return if (id < fixture.count) fixture.history(id) else additions[id - fixture.count]
    }

    var replyTo by mutableStateOf<Int?>(null)
    val quote get() = replyTo?.let { id ->
        val source = message(id)
        Quote(id, source.author, source.text)
    }

    val saved = mutableStateMapOf<Int, Boolean>()
    var decision by mutableStateOf<Action?>(null)
        private set
    var streaming by mutableStateOf(false)
        private set
    var notice by mutableStateOf<String?>(null)
        private set

    private var noticeJob: kotlinx.coroutines.Job? = null
    private fun announce(action: Action) {
        noticeJob?.cancel()
        noticeJob = viewModelScope.launch {
            notice = action.outcome
            delay(2600)
            notice = null
        }
    }

    fun decide(action: Action) {
        decision = action
    }

    fun toggle(id: Int) {
        if (saved.remove(id) != null) announce(fixture.unsave)
        else {
            saved[id] = true
            announce(fixture.save)
        }
    }

    fun older() {
        historyCount += fixture.pageSize
        announce(fixture.older)
    }

    fun send(text: String) {
        if (text.isBlank()) return
        additions.add(Message(fixture.count + additions.size, "You", text.trim(), quote))
        replyTo = null
        announce(fixture.send)
    }

    fun stream() {
        if (streaming) {
            return
        }
        streaming = true
        val index = additions.size
        val reply = fixture.reply
        val chunks = reply.getJSONArray("chunks")
        additions.add(Message(fixture.count + index, reply.getString("author"), chunks.getString(0)))
        viewModelScope.launch {
            for (i in 1 until chunks.length()) {
                delay(reply.getLong("intervalMs"))
                val current = additions[index]
                additions[index] = current.copy(text = current.text + chunks.getString(i))
            }
            streaming = false
            announce(fixture.stream)
        }
    }
}

package app.toduck

import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar
import java.util.Locale
import java.util.UUID
import java.net.URI

data class Repeat(
    val kind: String = "none",
    val every: Int = 1,
    val unit: String = "day",
    val days: List<Int> = emptyList(),
    val day: Int? = null,
)

data class Category(
    val id: String,
    val name: String,
    val createdAt: String,
    val updatedAt: String,
    val deleted: Boolean = false,
)

data class Project(
    val id: String,
    val name: String,
    val createdAt: String,
    val updatedAt: String,
    val deleted: Boolean = false,
)

data class Task(
    val id: String,
    val title: String,
    val notes: String,
    val categoryId: String?,
    val projectId: String? = null,
    val date: String?,
    val repeat: Repeat,
    val done: Boolean,
    val completedAt: String?,
    val createdAt: String,
    val updatedAt: String,
    val deleted: Boolean = false,
    val ownerId: String? = null,
    val sharedWith: List<String> = emptyList(),
)

data class Doc(
    val tasks: List<Task>,
    val categories: List<Category>,
    val projects: List<Project> = emptyList(),
)

fun todayKey(): String = toKey(Calendar.getInstance())

fun toKey(c: Calendar): String =
    String.format(Locale.ROOT, "%04d-%02d-%02d", c.get(Calendar.YEAR), c.get(Calendar.MONTH) + 1, c.get(Calendar.DAY_OF_MONTH))

fun tryParseKey(key: String): Calendar? {
    val parts = key.split("-")
    if (parts.size != 3) return null
    val year = parts[0].toIntOrNull() ?: return null
    val month = parts[1].toIntOrNull() ?: return null
    val day = parts[2].toIntOrNull() ?: return null
    return Calendar.getInstance().apply {
        set(Calendar.YEAR, year)
        set(Calendar.MONTH, month - 1)
        set(Calendar.DAY_OF_MONTH, day)
        set(Calendar.HOUR_OF_DAY, 12)
        set(Calendar.MINUTE, 0)
        set(Calendar.SECOND, 0)
        set(Calendar.MILLISECOND, 0)
    }
}

fun parseKey(key: String): Calendar =
    tryParseKey(key) ?: throw IllegalArgumentException("Not a date: $key")

fun addDays(key: String, n: Int): String {
    val c = parseKey(key)
    c.add(Calendar.DAY_OF_MONTH, n)
    return toKey(c)
}

fun jsDay(c: Calendar): Int = c.get(Calendar.DAY_OF_WEEK) - 1

fun daysBetween(a: String, b: String): Int =
    Math.round((parseKey(b).timeInMillis - parseKey(a).timeInMillis) / 86_400_000.0).toInt()

private fun daysInMonth(c: Calendar): Int =
    Calendar.getInstance().apply {
        timeInMillis = c.timeInMillis
        set(Calendar.DAY_OF_MONTH, 1)
        add(Calendar.MONTH, 1)
        add(Calendar.DAY_OF_MONTH, -1)
    }.get(Calendar.DAY_OF_MONTH)

fun nextOccurrence(anchor: String, repeat: Repeat, after: String): String? {
    if (repeat.kind == "none" || (repeat.kind == "days" && repeat.days.isEmpty())) return null
    val rule = anchorMonth(repeat, anchor)
    var cursor = addDays(after, 1)
    val limit = if (rule.kind == "interval" && rule.unit == "month") rule.every.coerceIn(1, 99) * 32 + 40 else 800
    repeat(limit) {
        if (matches(cursor, anchor, rule)) return cursor
        cursor = addDays(cursor, 1)
    }
    return null
}

private fun matches(day: String, anchor: String, repeat: Repeat): Boolean {
    val d = parseKey(day)
    val a = parseKey(anchor)
    return when (repeat.kind) {
        "daily" -> true
        "weekdays" -> jsDay(d) != 0 && jsDay(d) != 6
        "weekly" -> jsDay(d) == jsDay(a)
        "monthly" -> d.get(Calendar.DAY_OF_MONTH) == minOf(monthAnchor(repeat, a), daysInMonth(d))
        "interval" -> {
            val every = repeat.every.coerceIn(1, 99)
            when (repeat.unit) {
                "week" -> {
                    val diff = daysBetween(anchor, day)
                    diff >= 0 && diff % (every * 7) == 0
                }
                "month" -> {
                    val months = (d.get(Calendar.YEAR) - a.get(Calendar.YEAR)) * 12 +
                        (d.get(Calendar.MONTH) - a.get(Calendar.MONTH))
                    months >= 0 && months % every == 0 &&
                        d.get(Calendar.DAY_OF_MONTH) == minOf(monthAnchor(repeat, a), daysInMonth(d))
                }
                else -> {
                    val diff = daysBetween(anchor, day)
                    diff >= 0 && diff % every == 0
                }
            }
        }
        "days" -> repeat.days.contains(jsDay(d))
        else -> false
    }
}

fun advance(task: Task, today: String = todayKey()): Task {
    val now = java.time.Instant.now().toString()
    if (task.repeat.kind == "none") {
        val done = !task.done
        return task.copy(done = done, completedAt = if (done) now else null, updatedAt = now)
    }
    // A repeating task with a date parseKey cannot read used to crash the
    // activity and the widget. Leave that date alone instead of rewriting it
    // to today, which would reschedule the task and then sync the fiction.
    if (task.date != null && tryParseKey(task.date) == null) {
        val done = !task.done
        return task.copy(done = done, completedAt = if (done) now else null, updatedAt = now)
    }
    val anchor = task.date ?: today
    val after = if (task.date != null && task.date > today) task.date else today
    val rule = anchorMonth(task.repeat, anchor)
    val next = nextOccurrence(anchor, rule, after)
        ?: return task.copy(done = true, completedAt = now, updatedAt = now)
    return task.copy(date = next, repeat = rule, done = false, completedAt = now, updatedAt = now)
}

private fun monthAnchor(repeat: Repeat, anchor: Calendar): Int = repeat.day ?: anchor.get(Calendar.DAY_OF_MONTH)

private fun anchorMonth(repeat: Repeat, anchor: String): Repeat {
    if (repeat.day != null) return repeat
    val parsed = tryParseKey(anchor) ?: return repeat
    val day = parsed.get(Calendar.DAY_OF_MONTH)
    return if (repeat.kind == "monthly" || (repeat.kind == "interval" && repeat.unit == "month")) {
        repeat.copy(day = day)
    } else {
        repeat
    }
}

fun repeatLabel(repeat: Repeat): String = when (repeat.kind) {
    "daily" -> "Every day"
    "weekdays" -> "Weekdays"
    "weekly" -> "Every week"
    "monthly" -> "Every month"
    "interval" -> if (repeat.every <= 1) "Every ${repeat.unit}" else "Every ${repeat.every} ${repeat.unit}s"
    "days" -> if (repeat.days.isEmpty()) "Choose days" else repeat.days.sorted().joinToString(" ")
    else -> "Once"
}

fun newId(): String = UUID.randomUUID().toString()

fun parseDoc(raw: String): Doc {
    val root = JSONObject(raw.ifBlank { "{}" })
    return Doc(
        parseTasks(root.optJSONArray("tasks")),
        parseCategories(root.optJSONArray("categories")),
        parseProjects(root.optJSONArray("projects")),
    )
}

private fun stableMissingId(task: JSONObject): String {
    val raw = listOf(
        task.optString("createdAt"),
        task.optString("title"),
        if (!task.has("date") || task.isNull("date")) "" else task.optString("date"),
        task.optString("updatedAt"),
        task.optString("notes"),
    ).joinToString("\u0000")
    return "missing-" + raw.hashCode().toUInt().toString(16)
}

private fun parseTasks(array: JSONArray?): List<Task> {
    if (array == null) return emptyList()
    return buildList {
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            val rawId = o.optString("id")
            // A blank id used to collapse every such task into one map entry
            // in mergeTasks. Keep the row, under an id that stays the same
            // across parses, instead of dropping it on the next sync.
            val id = rawId.ifBlank { stableMissingId(o) }
            val repeat = o.optJSONObject("repeat")
            val days = mutableListOf<Int>()
            val dayArr = repeat?.optJSONArray("days")
            if (dayArr != null) for (d in 0 until dayArr.length()) days.add(dayArr.optInt(d))
            add(
                Task(
                    id = id,
                    title = o.optString("title"),
                    notes = o.optString("notes"),
                    categoryId = if (!o.has("categoryId") || o.isNull("categoryId")) null else o.getString("categoryId"),
                    projectId = if (!o.has("projectId") || o.isNull("projectId")) null else o.getString("projectId"),
                    date = if (!o.has("date") || o.isNull("date")) null else o.getString("date"),
                    repeat = Repeat(
                        kind = repeat?.optString("kind", "none") ?: "none",
                        every = repeat?.optInt("every", 1) ?: 1,
                        unit = repeat?.optString("unit", "day") ?: "day",
                        days = days,
                        day = if (repeat != null && repeat.has("day") && !repeat.isNull("day")) repeat.optInt("day") else null,
                    ),
                    done = o.optBoolean("done", false),
                    completedAt = if (!o.has("completedAt") || o.isNull("completedAt")) null else o.getString("completedAt"),
                    createdAt = o.optString("createdAt"),
                    updatedAt = o.optString("updatedAt"),
                    deleted = o.optBoolean("deleted", false),
                    ownerId = if (!o.has("ownerId") || o.isNull("ownerId")) null else o.getString("ownerId"),
                    sharedWith = buildList {
                        val arr = o.optJSONArray("sharedWith")
                        if (arr != null) for (j in 0 until arr.length()) add(arr.optString(j))
                    },
                ),
            )
        }
    }
}

private fun parseCategories(array: JSONArray?): List<Category> {
    if (array == null) return emptyList()
    return buildList {
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            add(
                Category(
                    id = o.optString("id"),
                    name = o.optString("name"),
                    createdAt = o.optString("createdAt"),
                    updatedAt = o.optString("updatedAt"),
                    deleted = o.optBoolean("deleted", false),
                ),
            )
        }
    }
}

private fun parseProjects(array: JSONArray?): List<Project> {
    if (array == null) return emptyList()
    return buildList {
        for (i in 0 until array.length()) {
            val o = array.optJSONObject(i) ?: continue
            add(
                Project(
                    id = o.optString("id"),
                    name = o.optString("name"),
                    createdAt = o.optString("createdAt"),
                    updatedAt = o.optString("updatedAt"),
                    deleted = o.optBoolean("deleted", false),
                ),
            )
        }
    }
}

fun Doc.toJson(): String {
    val tasks = JSONArray()
    for (task in this.tasks) {
        val repeat = JSONObject()
            .put("kind", task.repeat.kind)
            .put("every", task.repeat.every)
            .put("unit", task.repeat.unit)
            .put("days", JSONArray(task.repeat.days))
        if (task.repeat.day != null) repeat.put("day", task.repeat.day)
        tasks.put(
            JSONObject()
                .put("id", task.id)
                .put("title", task.title)
                .put("notes", task.notes)
                .put("categoryId", task.categoryId ?: JSONObject.NULL)
                .put("projectId", task.projectId ?: JSONObject.NULL)
                .put("date", task.date ?: JSONObject.NULL)
                .put("repeat", repeat)
                .put("done", task.done)
                .put("completedAt", task.completedAt ?: JSONObject.NULL)
                .put("createdAt", task.createdAt)
                .put("updatedAt", task.updatedAt)
                .put("deleted", task.deleted)
                .put("ownerId", task.ownerId ?: JSONObject.NULL)
                .put("sharedWith", JSONArray(task.sharedWith)),
        )
    }
    val categories = JSONArray()
    for (category in this.categories) {
        categories.put(
            JSONObject()
                .put("id", category.id)
                .put("name", category.name)
                .put("createdAt", category.createdAt)
                .put("updatedAt", category.updatedAt)
                .put("deleted", category.deleted),
        )
    }
    val projects = JSONArray()
    for (project in this.projects) {
        projects.put(
            JSONObject()
                .put("id", project.id)
                .put("name", project.name)
                .put("createdAt", project.createdAt)
                .put("updatedAt", project.updatedAt)
                .put("deleted", project.deleted),
        )
    }
    return JSONObject().put("tasks", tasks).put("categories", categories).put("projects", projects).toString()
}

/** https anywhere. http only for loopback, a single-label or local name, or a private address. */
fun tokenMayUse(base: String): Boolean {
    val uri = try {
        URI(base.trim())
    } catch (_: Exception) {
        return false
    }
    val scheme = uri.scheme?.lowercase() ?: return false
    if (scheme == "https") return true
    if (scheme != "http") return false
    val host = uri.host?.lowercase()?.removePrefix("[")?.removeSuffix("]") ?: return false
    if (host.contains(':')) return isLocalIp(host)
    if (host == "localhost" || host.endsWith(".localhost")) return true
    if (host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".home.arpa")) return true
    if (!host.contains('.')) return true
    return isLocalIp(host)
}

private fun isLocalIp(host: String): Boolean {
    val v4 = host.split('.')
    if (v4.size == 4 && v4.all { (it.toIntOrNull() ?: -1) in 0..255 }) {
        val a = v4[0].toInt()
        val b = v4[1].toInt()
        return a == 10 || a == 127 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 169 && b == 254)
    }
    if (!host.contains(':')) return false
    if (host == "::1" || host == "0:0:0:0:0:0:0:1") return true
    if (host.startsWith("fe80:")) return true
    if (host.startsWith("fc") || host.startsWith("fd")) return true
    val mapped = host.substringAfter("::ffff:", "")
    if (mapped.contains('.')) return isLocalIp(mapped)
    return false
}

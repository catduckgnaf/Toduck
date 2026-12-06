package app.toduck

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.net.HttpURLConnection
import java.net.URL

object Store {
    private const val PREF = "toduck"
    private const val KEY = "doc"
    private const val URL_KEY = "serverUrl"
    private const val TOKEN_KEY = "serverToken"

    fun load(context: Context): Doc {
        val raw = context.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString(KEY, null) ?: return Doc(emptyList(), emptyList())
        return try {
            parseDoc(raw)
        } catch (_: Exception) {
            Doc(emptyList(), emptyList(), emptyList())
        }
    }

    fun save(context: Context, doc: Doc) {
        context.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putString(KEY, doc.toJson()).apply()
        refreshWidgets(context)
    }

    private const val SECRET_PREF = "toduck_secret"

    private fun secretPrefs(context: Context): SharedPreferences {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()
        return EncryptedSharedPreferences.create(
            context,
            SECRET_PREF,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
        )
    }

    fun credentials(context: Context): Pair<String, String> {
        val secret = secretPrefs(context)
        val storedUrl = secret.getString(URL_KEY, null)
        val storedToken = secret.getString(TOKEN_KEY, null)
        if (storedUrl != null || storedToken != null) {
            return (storedUrl ?: "") to (storedToken ?: "")
        }
        val plain = context.getSharedPreferences(PREF, Context.MODE_PRIVATE)
        val url = plain.getString(URL_KEY, "") ?: ""
        val token = plain.getString(TOKEN_KEY, "") ?: ""
        if (url.isNotEmpty() || token.isNotEmpty()) {
            secret.edit().putString(URL_KEY, url).putString(TOKEN_KEY, token).apply()
            plain.edit().remove(URL_KEY).remove(TOKEN_KEY).apply()
        }
        return url to token
    }

    fun saveCredentials(context: Context, url: String, token: String) {
        secretPrefs(context).edit()
            .putString(URL_KEY, url.trim().trimEnd('/'))
            .putString(TOKEN_KEY, token.trim())
            .apply()
        context.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit()
            .remove(URL_KEY)
            .remove(TOKEN_KEY)
            .apply()
    }

    fun refreshWidgets(context: Context) {
        val manager = AppWidgetManager.getInstance(context)
        val ids = manager.getAppWidgetIds(ComponentName(context, TodayWidget::class.java))
        if (ids.isEmpty()) return
        context.sendBroadcast(
            Intent(context, TodayWidget::class.java).apply {
                action = AppWidgetManager.ACTION_APPWIDGET_UPDATE
                putExtra(AppWidgetManager.EXTRA_APPWIDGET_IDS, ids)
            },
        )
    }

    fun sync(context: Context): String {
        val (url, token) = credentials(context)
        if (url.isBlank() || token.isBlank()) return "Add a server address and token first."
        return try {
            save(context, sync(url, token, load(context)))
            "Synced"
        } catch (error: Exception) {
            "Saved on this device. Not synced: ${error.message ?: "server unavailable"}"
        }
    }

    fun sync(base: String, token: String, local: Doc): Doc {
        if (!tokenMayUse(base)) error("Refusing to send the token to a public host over http")
        var current = local
        repeat(3) { attempt ->
            val remote = http(base, token, "GET", null, null)
            if (remote.code !in 200..299) error(remote.text.ifBlank { "Server responded ${remote.code}" })
            current = Doc(
                mergeTasks(current.tasks, remote.doc.tasks),
                mergeCategories(current.categories, remote.doc.categories),
                mergeProjects(current.projects, remote.doc.projects),
            )
            val saved = http(base, token, "PUT", current.toJson(), remote.revision)
            if (saved.code == 200) return current
            if (saved.code != 409 || attempt == 2) error(saved.text.ifBlank { "Server responded ${saved.code}" })
        }
        error("Server state kept changing")
    }

    private fun mergeTasks(local: List<Task>, remote: List<Task>): List<Task> {
        val map = linkedMapOf<String, Task>()
        remote.forEach { map[it.id] = it }
        local.forEach { item ->
            val other = map[item.id]
            if (other == null || item.updatedAt > other.updatedAt) map[item.id] = item
        }
        return map.values.toList()
    }

    private fun mergeCategories(local: List<Category>, remote: List<Category>): List<Category> {
        val map = linkedMapOf<String, Category>()
        remote.forEach { map[it.id] = it }
        local.forEach { item ->
            val other = map[item.id]
            if (other == null || item.updatedAt > other.updatedAt) map[item.id] = item
        }
        return map.values.toList()
    }

    private fun mergeProjects(local: List<Project>, remote: List<Project>): List<Project> {
        val map = linkedMapOf<String, Project>()
        remote.forEach { map[it.id] = it }
        local.forEach { item ->
            val other = map[item.id]
            if (other == null || item.updatedAt > other.updatedAt) map[item.id] = item
        }
        return map.values.toList()
    }

    private data class Response(val code: Int, val revision: String, val text: String, val doc: Doc)

    private fun http(base: String, token: String, method: String, body: String?, revision: String?): Response {
        val path = if (method == "GET" || method == "PUT") "/v1/state" else "/health"
        val conn = (URL(base.trimEnd('/') + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = 8000
            readTimeout = 8000
            setRequestProperty("Authorization", "Bearer $token")
            if (revision != null) setRequestProperty("If-Match", revision)
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
                outputStream.use { it.write(body.toByteArray()) }
            }
        }
        val code = conn.responseCode
        val text = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.readText().orEmpty()
        val doc = if (method == "GET" && code in 200..299) parseDoc(text) else Doc(emptyList(), emptyList())
        return Response(code, conn.getHeaderField("ETag").orEmpty(), text, doc)
    }
}

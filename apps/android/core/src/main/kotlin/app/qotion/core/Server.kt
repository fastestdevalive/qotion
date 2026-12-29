package app.qotion.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.serializer
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** A refusal from the server, or [NETWORK] when it did not answer. The message can be shown as it is. */
class ApiException(val code: String, message: String, val status: Int = 0) : Exception(message) {
    val offline: Boolean get() = code == NETWORK

    companion object { const val NETWORK = "NETWORK" }
}

private val LOOPBACK = setOf("localhost", "127.0.0.1", "::1")
private val HOME_NETWORK = Regex("""(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)[\d.]+""")

/** The server address a person typed, or a failure whose message says what is wrong with it. */
fun parseAddress(input: String, allowHomeNetwork: Boolean = false): Result<String> {
    fun refuse(message: String) = Result.failure<String>(IllegalArgumentException(message))
    val text = input.trim()
    if (text.isEmpty()) return refuse("Enter your server's address.")
    val scheme = Regex("^([a-z][a-z0-9+.-]*)://", RegexOption.IGNORE_CASE).find(text)?.groupValues?.get(1)?.lowercase()
    if (scheme != null && scheme != "https" && scheme != "http") return refuse("The address must start with https://.")
    val host = text.takeWhile { it != ':' && it != '/' }.lowercase()
    val url = (if (scheme != null) text else "${if (host in LOOPBACK) "http" else "https"}://$text").toHttpUrlOrNull() ?: return refuse("That doesn't look like a web address.")
    if (url.username.isNotEmpty() || url.password.isNotEmpty()) return refuse("Leave the user name and password out of the address.")
    if (!url.isHttps && url.host !in LOOPBACK && !(allowHomeNetwork && HOME_NETWORK.matches(url.host))) {
        return refuse("Qotion needs an https:// address on phones. Tailscale can give your server one.")
    }
    return Result.success(url.originText())
}

private fun HttpUrl.originText(): String = "$scheme://${if (':' in host) "[$host]" else host}" + if (port == HttpUrl.defaultPort(scheme)) "" else ":$port"

/** Keeps the sign-in cookies of one server in a private file. */
class CookieFile(private val file: File, private val origin: HttpUrl) : CookieJar {
    private val cookies = LinkedHashMap<String, Cookie>()

    init {
        runCatching { file.readLines() }.getOrDefault(emptyList()).mapNotNull { Cookie.parse(origin, it) }.forEach { cookies[it.name] = it }
    }

    @Synchronized override fun loadForRequest(url: HttpUrl): List<Cookie> {
        if (url.host != origin.host || url.port != origin.port || url.scheme != origin.scheme) return emptyList()
        val now = System.currentTimeMillis()
        // Browsers send Secure cookies to this device itself over http, and so does the app.
        return cookies.values.filter { it.expiresAt > now && url.encodedPath.startsWith(it.path) && (!it.secure || url.isHttps || url.host in LOOPBACK) }
    }

    @Synchronized override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
        if (url.host != origin.host || url.port != origin.port) return
        for (c in cookies) if (c.expiresAt <= System.currentTimeMillis()) this.cookies.remove(c.name) else this.cookies[c.name] = c
        save()
    }

    @Synchronized fun clear() {
        cookies.clear()
        save()
    }

    private fun save() {
        val next = File(file.path + ".new")
        next.writeText(cookies.values.joinToString("\n"))
        next.renameTo(file)
    }
}

/** One Qotion server. [cookies] hold every account signed in on this device. */
class Server(val origin: String, val cookies: CookieFile, base: OkHttpClient = OkHttpClient()) {
    constructor(origin: String, folder: File) : this(origin, CookieFile(File(folder.apply { mkdirs() }, "cookies"), origin.toHttpUrl()))

    private val url = origin.toHttpUrl()
    val http: OkHttpClient = base.newBuilder()
        .cookieJar(cookies)
        .followRedirects(true)
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .addInterceptor { chain ->
            val request = chain.request()
            // The server refuses writes and live connections that do not name its own address.
            chain.proceed(if (request.url.host == url.host && request.url.port == url.port) request.newBuilder().header("Origin", origin).build() else request)
        }
        .build()

    fun resolve(path: String): HttpUrl = url.resolve(path) ?: throw IllegalArgumentException("Bad path $path")

    suspend fun send(request: Request): Response = suspendCancellableCoroutine { done ->
        val call = http.newCall(request)
        done.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) =
                done.resumeWithException(ApiException(ApiException.NETWORK, "Can't reach your Qotion server. Check your connection."))
            override fun onResponse(call: Call, response: Response) = done.resume(response) { _, r, _ -> r.close() }
        })
    }

    suspend fun text(method: String, path: String, body: JsonElement? = null, headers: Map<String, String> = emptyMap()): String {
        val request = Request.Builder().url(resolve(path)).method(method, if (method == "GET") null else (body ?: JsonObject(emptyMap())).toString().toRequestBody(JSON))
        for ((name, value) in headers) request.header(name, value)
        return read(send(request.build()))
    }

    internal suspend fun read(response: Response): String = withContext(Dispatchers.IO) {
        response.use {
            val text = try {
                it.body.string()
            } catch (_: IOException) {
                throw ApiException(ApiException.NETWORK, "The connection to your Qotion server was cut.")
            }
            if (it.isSuccessful) return@use text
            val error = runCatching { AppJson.parseToJsonElement(text) }.getOrNull().obj?.get("error").obj
            // Proxies answer for a server that is down.
            if (error == null && it.code in 502..504) throw ApiException(ApiException.NETWORK, "Your Qotion server isn't answering.")
            throw ApiException(error?.get("code").str ?: "HTTP_${it.code}", error?.get("message").str ?: "The server answered with error ${it.code}.", it.code)
        }
    }

    /** Checks that Qotion answers at this address. */
    suspend fun meta(): ServerMeta {
        val text = try {
            text("GET", "/api/v1/meta")
        } catch (e: ApiException) {
            throw if (e.offline) ApiException(ApiException.NETWORK, "Couldn't reach this address. Check it, and that this phone can open it in a browser.") else NOT_QOTION
        }
        return runCatching { AppJson.decodeFromString<ServerMeta>(text) }.getOrElse { throw NOT_QOTION }
    }

    suspend fun accounts(): List<Account> = AppJson.decodeFromString<Accounts>(text("GET", "/api/v1/accounts")).accounts

    /** Trades the code the browser sent back for this app's own sign-in. */
    suspend fun redeem(code: String, verifier: String): Int = AppJson.decodeFromString<AppSignInAnswer>(
        text("POST", "/api/v1/accounts/app", jsonOf("code" to js(code), "codeVerifier" to js(verifier))),
    ).accountIndex

    private companion object {
        val JSON = "application/json".toMediaType()
        val NOT_QOTION = ApiException("NOT_QOTION", "Something answered at this address, but it isn't a Qotion server.")
    }
}

/** A browser sign-in in progress. The secret stays in the app, so a caught link is useless to another app. */
data class SignInAttempt(val secret: String) {
    fun url(origin: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(secret.toByteArray())
        val challenge = Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        return "$origin/app-sign-in?code_challenge=$challenge&redirect_uri=qotion%3A%2F%2Fauth"
    }

    companion object {
        private val CODE = Regex("[?&]code=([A-Za-z0-9_-]{43})(?:[&#]|$)")
        fun create() = SignInAttempt(ByteArray(32).also(SecureRandom()::nextBytes).joinToString("") { "%02x".format(it) })
        fun codeIn(link: String): String? = CODE.find(link)?.groupValues?.get(1)
    }
}

/** The server API as one signed-in person. */
class Api(val server: Server, account: Account) {
    @Volatile var account: Account = account
        private set
    val userId: String = account.userId

    private fun pins(ifMatch: Int?) = buildMap {
        put("X-TN-Account", account.index.toString())
        put("X-TN-User", userId)
        if (ifMatch != null) put("If-Match", ifMatch.toString())
    }

    /** The answer's JSON. When another account signed out and the numbers moved, finds this person's new number and tries once more. */
    suspend fun text(method: String, path: String, body: JsonElement? = null, ifMatch: Int? = null): String = try {
        server.text(method, path, body, pins(ifMatch))
    } catch (e: ApiException) {
        if (e.code != "ACCOUNT_MISMATCH") throw e
        account = server.accounts().find { it.userId == userId } ?: throw ApiException("ACCOUNT_NOT_SIGNED_IN", "You were signed out. Sign in again.", 401)
        server.text(method, path, body, pins(ifMatch))
    }

    suspend fun <T> call(reader: DeserializationStrategy<T>, method: String, path: String, body: JsonElement? = null, ifMatch: Int? = null): T {
        val text = text(method, path, body, ifMatch)
        return withContext(Dispatchers.Default) { AppJson.decodeFromString(reader, text) }
    }

    suspend inline fun <reified T> get(path: String): T = call(serializer<T>(), "GET", path)
    suspend inline fun <reified T> post(path: String, body: JsonElement? = null): T = call(serializer<T>(), "POST", path, body)
    suspend inline fun <reified T> put(path: String, body: JsonElement? = null, ifMatch: Int? = null): T = call(serializer<T>(), "PUT", path, body, ifMatch)
    suspend inline fun <reified T> patch(path: String, body: JsonElement? = null): T = call(serializer<T>(), "PATCH", path, body)
    suspend fun delete(path: String, body: JsonElement? = null) { text("DELETE", path, body) }

    /** Uploads a file to a page and waits until the server has checked it. */
    suspend fun upload(workspaceId: String, pageId: String, name: String, mime: String, size: Long, content: RequestBody): FileMeta {
        val base = "/api/v1/workspaces/$workspaceId/files"
        val made = post<NewFile>(base, jsonOf("pageId" to js(pageId), "name" to js(name.takeLast(255)), "mime" to js(mime), "size" to js(size.toDouble())))
        val put = Request.Builder().url(server.resolve(made.upload.url)).put(content)
        for ((key, value) in made.upload.headers) put.header(key, value)
        server.read(server.send(put.build()))
        var file = post<FileAnswer>("$base/${made.file.id}/complete").file
        var tries = 0
        while (file.status == "processing" && tries++ < 20) {
            kotlinx.coroutines.delay(500)
            file = get<FileAnswer>("$base/${made.file.id}").file
        }
        if (file.status == "failed") throw ApiException("FILE_FAILED", "The server couldn't read this file.")
        return file
    }

    /** Headers for loading a picture or file with another client. */
    fun fileHeaders(): Map<String, String> = pins(null)
}

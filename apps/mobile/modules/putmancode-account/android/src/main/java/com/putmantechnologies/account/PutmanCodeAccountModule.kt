package com.putmantechnologies.account

import android.content.Intent
import android.net.Uri
import android.os.SystemClock
import android.util.Base64
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.MessageDigest
import java.security.SecureRandom
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class PutmanCodeAccountModule : Module() {
  private fun encoded(bytes: ByteArray): String =
    Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

  private fun random(size: Int): String = encoded(
    ByteArray(size).also { SecureRandom().nextBytes(it) }
  )

  private fun authorizeUrl(endpoint: String, query: Map<String, String>): Uri =
    Uri.parse(endpoint).buildUpon()
      .apply { query.forEach { (name, value) -> appendQueryParameter(name, value) } }
      .build()

  private fun readRequestLine(socket: Socket): String {
    val input = socket.getInputStream()
    val line = StringBuilder()
    while (line.length < 8192) {
      val c = input.read()
      if (c == -1 || c == 10) break
      line.append(c.toChar())
    }
    return line.toString()
  }

  /** Answers one loopback request and returns the authorization code when it is the callback. */
  private fun answerCallback(socket: Socket, state: String): String? {
    socket.soTimeout = 3000
    return try {
      val words = readRequestLine(socket).trim().split(' ')
      val uri = Uri.parse(words.getOrNull(1) ?: "")
      val valid = words.firstOrNull() == "GET" && uri.path == "/" &&
        state == uri.getQueryParameter("state") && uri.isRelative
      val reply = if (valid) "200 OK" else "404 Not Found"
      val body = if (valid) "Return to PutmanCode." else ""
      val response =
        "HTTP/1.1 $reply\r\n" +
          "Content-Type: text/plain\r\n" +
          "Cache-Control: no-store\r\n" +
          "Connection: close\r\n" +
          "Content-Length: ${body.length}\r\n\r\n" +
          body
      socket.getOutputStream().write(response.toByteArray())
      if (valid) uri.getQueryParameter("code") ?: error("Microsoft sign-in was declined.") else null
    } catch (_: SocketTimeoutException) {
      // A browser can preconnect before issuing the callback request.
      null
    }
  }

  private fun awaitCode(server: ServerSocket, state: String): String {
    val deadline = SystemClock.elapsedRealtime() + 180000
    var code: String? = null
    while (code == null && SystemClock.elapsedRealtime() < deadline) {
      server.soTimeout = (deadline - SystemClock.elapsedRealtime()).coerceAtLeast(1).toInt()
      code = server.accept().use { socket -> answerCallback(socket, state) }
    }
    return code ?: error("Microsoft sign-in expired.")
  }

  override fun definition() = ModuleDefinition {
    Name("PutmanCodeAccount")
    AsyncFunction("authorize") Coroutine { endpoint: String, client: String, scope: String ->
      require(
        Uri.parse(endpoint).host == "login.microsoftonline.com" &&
          Uri.parse(endpoint).scheme == "https"
      )
      val activity = appContext.currentActivity ?: error("Open PutmanCode to sign in.")
      val state = random(32)
      val verifier = random(48)
      val challenge = encoded(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()))
      withContext(Dispatchers.IO) {
        ServerSocket().use { server ->
          server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0))
          val redirect = "http://localhost:${server.localPort}"
          val url = authorizeUrl(
            endpoint,
            mapOf(
              "client_id" to client,
              "scope" to scope,
              "response_type" to "code",
              "redirect_uri" to redirect,
              "state" to state,
              "code_challenge" to challenge,
              "code_challenge_method" to "S256",
              "prompt" to "select_account"
            )
          )
          withContext(Dispatchers.Main) { activity.startActivity(Intent(Intent.ACTION_VIEW, url)) }
          mapOf(
            "code" to awaitCode(server, state),
            "redirectUri" to redirect,
            "verifier" to verifier
          )
        }
      }
    }
  }
}

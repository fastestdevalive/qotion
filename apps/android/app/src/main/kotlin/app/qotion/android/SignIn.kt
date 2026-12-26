package app.qotion.android

import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.qotion.core.parseAddress

@Composable private fun Welcome(content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(28.dp), Arrangement.Center, Alignment.CenterHorizontally) {
        Column(Modifier.widthIn(max = 400.dp).fillMaxWidth(), Arrangement.spacedBy(14.dp), Alignment.CenterHorizontally) {
            Image(painterResource(R.drawable.icon_front), null, Modifier.size(112.dp))
            content()
        }
    }
}

@Composable fun SignIn(stage: Stage.SignedOut) {
    val model = LocalModel.current
    val context = LocalContext.current
    var address by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var wrong by rememberSaveable { mutableStateOf<String?>(null) }
    Welcome {
        val server = stage.server
        if (server == null) {
            T("Connect to Qotion", size = 24, weight = FontWeight.Bold)
            T("Enter the address you use for Qotion in a browser.", size = 15, color = colors.text2, align = TextAlign.Center)
            val go = {
                parseAddress(address).onSuccess { wrong = null; model.connect(it) }.onFailure { wrong = it.message }
                Unit
            }
            Field(address, { address = it; wrong = null }, "notes.example.com", Modifier.fillMaxWidth(), keyboard = KeyboardOptions(KeyboardCapitalization.None, false, KeyboardType.Uri), onDone = go)
            (wrong ?: stage.problem)?.let { T(it, size = 14, color = colors.danger, align = TextAlign.Center) }
            PrimaryButton("Continue", Modifier.fillMaxWidth(), address.isNotBlank(), stage.busy, go)
        } else {
            T("Sign in to Qotion", size = 24, weight = FontWeight.Bold)
            T(server.origin.substringAfter("://"), size = 15, color = colors.text2)
            stage.problem?.let { T(it, size = 14, color = colors.danger, align = TextAlign.Center) }
            if (stage.canSignIn) PrimaryButton("Sign in with your browser", Modifier.fillMaxWidth(), busy = stage.busy) { context.openWeb(model.beginSignIn(server)) }
            if (stage.testSignIn) {
                val go = { if (email.contains('@')) model.testSignIn(server, email.trim()) }
                T("This is a test server: any @test.local address signs in.", size = 13, color = colors.text3, align = TextAlign.Center)
                Field(email, { email = it }, "you@test.local", Modifier.fillMaxWidth(), keyboard = KeyboardOptions(KeyboardCapitalization.None, false, KeyboardType.Email), onDone = go)
                PrimaryButton("Test sign-in", Modifier.fillMaxWidth(), email.contains('@'), stage.busy, go)
            }
            if (!stage.canSignIn && !stage.testSignIn) PrimaryButton("Try again", Modifier.fillMaxWidth(), busy = stage.busy) { model.connect(server.origin) }
            T("Use another address", Modifier.clickable { model.forgetServer() }.padding(12.dp), 15, colors.text2)
        }
    }
}

@Composable fun NoWorkspace(stage: Stage.NoWorkspace) {
    val model = LocalModel.current
    Welcome {
        T("No workspace yet", size = 22, weight = FontWeight.Bold)
        T("${stage.account.email} isn't in a workspace. Create or join one in Qotion in a browser, then come back.", size = 15, color = colors.text2, align = TextAlign.Center)
        PrimaryButton("Try again", Modifier.fillMaxWidth()) { model.retry() }
        T("Use another address", Modifier.clickable { model.forgetServer() }.padding(12.dp), 15, colors.text2)
    }
}

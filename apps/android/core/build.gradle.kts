// Everything the app does without a screen: the database query engine, the server API and live page documents.
// Plain JVM code, so its tests run without a phone.
plugins {
    alias(libs.plugins.kotlin.jvm)
    alias(libs.plugins.kotlin.serialization)
}

val rust = rootProject.file("../../native/qotion-doc")
val bindings = layout.buildDirectory.dir("generated/uniffi")

/** Builds the shared page library for this computer and writes its Kotlin bindings. */
val generateBindings by tasks.registering(Exec::class) {
    inputs.dir(rust.resolve("src"))
    inputs.files(rust.resolve("Cargo.toml"), rust.resolve("Cargo.lock"))
    outputs.dir(bindings)
    workingDir = rust
    commandLine(
        "cargo", "run", "-q", "--features", "bindgen", "--bin", "uniffi-bindgen", "--",
        "generate", "--library", "target/debug/${System.mapLibraryName("qotion_doc")}",
        "--language", "kotlin", "--no-format", "--out-dir", bindings.get().asFile.path,
    )
    dependsOn(buildHostLibrary)
}
val buildHostLibrary by tasks.registering(Exec::class) {
    inputs.dir(rust.resolve("src"))
    inputs.files(rust.resolve("Cargo.toml"), rust.resolve("Cargo.lock"))
    outputs.file(rust.resolve("target/debug/${System.mapLibraryName("qotion_doc")}"))
    workingDir = rust
    commandLine("cargo", "build", "-q", "--features", "bindgen")
}

kotlin {
    jvmToolchain(21)
    compilerOptions { jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17 }
    sourceSets.main { kotlin.srcDir(generateBindings) }
}
java { targetCompatibility = JavaVersion.VERSION_17; sourceCompatibility = JavaVersion.VERSION_17 }

dependencies {
    api(libs.coroutines.core)
    api(libs.serialization.json)
    api(libs.okhttp)
    compileOnly(libs.jna)
    testImplementation(libs.jna)
    testImplementation(libs.junit)
}

tasks.test {
    dependsOn(buildHostLibrary)
    systemProperty("jna.library.path", rust.resolve("target/debug").path)
    systemProperty("fixtures", rootProject.file("../../native/fixtures").path)
    systemProperty("qotion.server", providers.gradleProperty("qotionServer").getOrElse(""))
    testLogging { events("failed"); exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL }
}

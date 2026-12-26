plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
}

val rust = rootProject.file("../../native/qotion-doc")
val jniLibs = layout.buildDirectory.dir("generated/jniLibs")

/** The shared page library for phones. Needs Rust, cargo-ndk and the Android NDK. */
val buildPageLibrary by tasks.registering(Exec::class) {
    val abis = providers.gradleProperty("qotionAbis").getOrElse("arm64-v8a").split(',')
    inputs.dir(rust.resolve("src"))
    inputs.files(rust.resolve("Cargo.toml"), rust.resolve("Cargo.lock"))
    inputs.property("abis", abis)
    outputs.dir(jniLibs)
    workingDir = rust
    commandLine(listOf("cargo", "ndk") + abis.flatMap { listOf("-t", it) } + listOf("-P", "26", "-o", jniLibs.get().asFile.path, "build", "-q", "--release"))
}

android {
    namespace = "app.qotion.android"
    compileSdk { version = release(37) { minorApiLevel = 2 } }
    defaultConfig {
        applicationId = "app.qotion.android"
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
        ndk { abiFilters += providers.gradleProperty("qotionAbis").getOrElse("arm64-v8a").split(',') }
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "rules.pro")
            // Enough to install it yourself. A store release needs a key of its own.
            signingConfig = signingConfigs.getByName("debug")
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    packaging { resources.excludes += "/META-INF/{AL2.0,LGPL2.1}" }
    testOptions { unitTests { isIncludeAndroidResources = true } }
}
androidComponents.onVariants { it.sources.jniLibs?.addGeneratedSourceDirectory(tasks.register<CopyLibrary>("copyPageLibrary${it.name}") { from.set(jniLibs); dependsOn(buildPageLibrary) }, CopyLibrary::to) }

abstract class CopyLibrary : DefaultTask() {
    @get:InputDirectory abstract val from: DirectoryProperty
    @get:OutputDirectory abstract val to: DirectoryProperty
    @TaskAction fun copy() { from.get().asFile.copyRecursively(to.get().asFile, overwrite = true) }
}

dependencies {
    implementation(project(":core"))
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.activity.compose)
    implementation(libs.lifecycle.compose)
    implementation(libs.lifecycle.viewmodel)
    implementation(libs.navigation.compose)
    implementation(libs.core.ktx)
    implementation(libs.browser)
    implementation(libs.coroutines.android)
    implementation(libs.coil.compose)
    implementation(libs.coil.okhttp)
    implementation(libs.jna) { artifact { type = "aar" } }

    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.junit)
    // The phone build of JNA has no library for this computer.
    testRuntimeOnly("net.java.dev.jna:jna:${libs.versions.jna.get()}@jar")
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.compose.test)
    testImplementation(libs.compose.test.manifest)
}

tasks.withType<Test>().configureEach {
    dependsOn(":core:buildHostLibrary")
    systemProperty("jna.library.path", rust.resolve("target/debug").path)
    systemProperty("qotion.server", providers.gradleProperty("qotionServer").getOrElse(""))
    systemProperty("screens", providers.gradleProperty("screens").getOrElse(layout.buildDirectory.dir("screens").get().asFile.path))
    systemProperty("roborazzi.test.record", "true")
    maxHeapSize = "2g"
    maxParallelForks = 3
}

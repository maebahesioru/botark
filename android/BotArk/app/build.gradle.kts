import org.gradle.api.GradleException

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
    id("org.jetbrains.kotlin.plugin.serialization")
}

// Single-source the Android version from the desktop package.json so an APK can
// never drift from the release tag. versionCode is derived deterministically:
// major * 1_000_000 + minor * 1_000 + patch (e.g. 0.22.1 -> 22001).
val packageJsonFile = rootProject.file("../../package.json")
val packageVersionName: String = run {
    val match = Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(packageJsonFile.readText())
        ?: throw GradleException("Cannot read \"version\" from ${packageJsonFile.absolutePath}")
    match.groupValues[1]
}

fun androidVersionCode(versionName: String): Int {
    val match = Regex("^(\\d+)\\.(\\d+)\\.(\\d+)").find(versionName)
        ?: throw GradleException("package.json version '$versionName' is not semver (major.minor.patch)")
    val major = match.groupValues[1].toInt()
    val minor = match.groupValues[2].toInt()
    val patch = match.groupValues[3].toInt()
    if (major > 2000 || minor > 999 || patch > 999) {
        throw GradleException("package.json version '$versionName' is out of range for Android versionCode")
    }
    return major * 1_000_000 + minor * 1_000 + patch
}

val packageVersionCode: Int = androidVersionCode(packageVersionName)

// The release workflow passes the same values computed by scripts/android-version.mjs;
// reject any drift instead of silently shipping mismatched metadata.
val suppliedVersionName = providers.gradleProperty("botarkVersionName").orNull
val suppliedVersionCode = providers.gradleProperty("botarkVersionCode").orNull
if (suppliedVersionName != null && suppliedVersionName != packageVersionName) {
    throw GradleException("botarkVersionName=$suppliedVersionName does not match package.json version $packageVersionName")
}
if (suppliedVersionCode != null && suppliedVersionCode != packageVersionCode.toString()) {
    throw GradleException("botarkVersionCode=$suppliedVersionCode does not match package.json versionCode $packageVersionCode")
}

// Release APKs are signed with a persistent upload keystore supplied at build time.
// Never fall back to the ephemeral debug keystore: every runner's debug key is
// different, so users could not upgrade in place and would lose paired devices.
val uploadKeystorePath: String? = System.getenv("ANDROID_KEYSTORE_PATH")?.takeIf { it.isNotBlank() }
val uploadKeystorePassword: String? = System.getenv("ANDROID_KEYSTORE_PASSWORD")?.takeIf { it.isNotEmpty() }
val uploadKeyAlias: String? = System.getenv("ANDROID_KEY_ALIAS")?.takeIf { it.isNotBlank() }
val uploadKeyPassword: String? = System.getenv("ANDROID_KEY_PASSWORD")?.takeIf { it.isNotEmpty() }
val hasUploadKeystore =
    uploadKeystorePath != null && uploadKeystorePassword != null && uploadKeyAlias != null && uploadKeyPassword != null

val releaseTasksRequested = gradle.startParameter.taskNames.any { requested ->
    val taskName = requested.substringAfterLast(':')
    taskName.contains("Release", ignoreCase = true) ||
        taskName == "assemble" ||
        taskName == "build" ||
        taskName == "bundle"
}
if (releaseTasksRequested && !hasUploadKeystore) {
    throw GradleException(
        "Release builds require a persistent upload keystore. Set ANDROID_KEYSTORE_PATH, " +
            "ANDROID_KEYSTORE_PASSWORD, ANDROID_KEY_ALIAS and ANDROID_KEY_PASSWORD " +
            "(see android/BotArk/README.md). Debug-signed APKs must never be shipped."
    )
}

android {
    namespace = "com.qybaihe.botark"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.qybaihe.botark"
        minSdk = 26
        targetSdk = 35
        versionCode = packageVersionCode
        versionName = packageVersionName

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
    }

    signingConfigs {
        if (hasUploadKeystore) {
            create("release") {
                storeFile = file(uploadKeystorePath!!)
                storePassword = uploadKeystorePassword
                keyAlias = uploadKeyAlias
                keyPassword = uploadKeyPassword
            }
        }
    }

    buildTypes {
        release {
            // Release builds are never debuggable; only the debug build type is.
            isDebuggable = false
            isMinifyEnabled = false
            if (hasUploadKeystore) {
                signingConfig = signingConfigs.getByName("release")
            }
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro"
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    packaging {
        resources {
            excludes += "/META-INF/{AL2.0,LGPL2.1}"
        }
    }
}

tasks.register("printAndroidVersion") {
    group = "help"
    description = "Prints the Android versionName and versionCode derived from package.json"
    doLast {
        println("versionName=$packageVersionName")
        println("versionCode=$packageVersionCode")
    }
}

dependencies {
    val composeBom = platform("androidx.compose:compose-bom:2025.03.00")
    implementation(composeBom)
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.ui:ui-graphics")
    implementation("androidx.compose.ui:ui-tooling-preview")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.material:material-icons-extended")

    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.lifecycle:lifecycle-runtime-ktx:2.8.7")
    implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.8.7")

    // Networking & Zero-Server Sync (HTTP + WebSocket + SSE)
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.7.3")

    // Encrypted Local Keystore Vault
    implementation("androidx.security:security-crypto:1.1.0-alpha06")

    // Native CameraX + ZXing QR Code Scanner (100% offline, zero Google Play Services dependency!)
    implementation("androidx.camera:camera-core:1.4.2")
    implementation("androidx.camera:camera-camera2:1.4.2")
    implementation("androidx.camera:camera-lifecycle:1.4.2")
    implementation("androidx.camera:camera-view:1.4.2")
    implementation("com.google.zxing:core:3.5.3")

    testImplementation("junit:junit:4.13.2")
    debugImplementation("androidx.compose.ui:ui-tooling")
}

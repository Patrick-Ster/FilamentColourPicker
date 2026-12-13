import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Ondertekenen: vaste sleutel via omgevingsvariabelen (GitHub-secrets of lokaal), anders de debug-sleutel.
// Android installeert een update alleen als hij met dezelfde sleutel is ondertekend als de vorige versie.
val keystoreFile = System.getenv("ANDROID_KEYSTORE_FILE")?.let { file(it) }?.takeIf { it.exists() }

// De webapp (app/static) zit in de app: in de telefoon-modus laadt de WebView hem uit assets/web/static.
abstract class CopyWebApp : DefaultTask() {
    @get:InputDirectory abstract val source: DirectoryProperty
    @get:OutputDirectory abstract val output: DirectoryProperty

    @TaskAction fun copy() {
        val out = output.get().asFile
        out.deleteRecursively()
        source.get().asFile.copyRecursively(File(out, "web/static"))
    }
}
val copyWebApp = tasks.register<CopyWebApp>("copyWebApp") {
    source.set(rootProject.layout.projectDirectory.dir("../app/static"))
}
androidComponents {
    onVariants { variant -> variant.sources.assets?.addGeneratedSourceDirectory(copyWebApp, CopyWebApp::output) }
}

android {
    namespace = "nl.filamentwiel.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "nl.filamentwiel.app"
        minSdk = 26
        targetSdk = 35
        versionCode = (System.getenv("VERSION_CODE") ?: "1").toInt()
        versionName = "0.6.1"
    }

    signingConfigs {
        if (keystoreFile != null) {
            create("release") {
                storeFile = keystoreFile
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        buildConfig = true
    }

    lint {
        // Volledig rapport als artefact; alleen echte fouten (lintVital) houden de build tegen.
        abortOnError = false
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation(project(":shared")) // logica en database van de lokale modus (zie mobile/ONTWERP.md)
    implementation("androidx.core:core:1.13.1") // alleen voor FileProvider (foto maken voor een upload)
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0") // QR-labels scannen in de app
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303") // org.json uit android.jar werkt niet in unit-tests
}

import org.jetbrains.kotlin.gradle.dsl.JvmTarget

// Gedeelde logica en database van Filament-wiel (Kotlin Multiplatform). Zie mobile/ONTWERP.md.
// Voorlopig alleen een JVM-target: Android gebruikt die jar direct; iOS-targets volgen met een macOS-runner.
plugins {
    kotlin("multiplatform")
    kotlin("plugin.serialization")
}

// De migraties van de server (map migrations/ in de repo) zijn de enige bron: bij het bouwen worden ze
// Kotlin-code, zodat server en app hetzelfde schema hebben.
val migrationsDir = layout.projectDirectory.dir("../../migrations")
val generatedDir = layout.buildDirectory.dir("generated/migrations")
val generateMigrations by tasks.registering {
    inputs.dir(migrationsDir)
    outputs.dir(generatedDir)
    doLast {
        val files = migrationsDir.asFile.listFiles { f -> f.name.matches(Regex("""\d+_.*\.sql""")) }!!
            .sortedBy { it.name.substringBefore('_').toInt() }
        val out = StringBuilder()
        out.append("// Gegenereerd uit migrations/*.sql door :shared:generateMigrations. Niet met de hand wijzigen.\n")
        out.append("package nl.filamentwiel.core.db\n\n")
        out.append("internal val MIGRATIONS: List<Migration> = listOf(\n")
        for (f in files) {
            val sql = f.readText(Charsets.UTF_8).replace("\r\n", "\n")
            check("\"\"\"" !in sql) { "Drie aanhalingstekens in ${f.name}" }
            val literal = sql.replace("$", "\${'$'}")
            out.append("    Migration(${f.name.substringBefore('_').toInt()}, \"${f.name}\", \"\"\"").append(literal).append("\"\"\"),\n")
        }
        out.append(")\n")
        val dir = generatedDir.get().asFile.resolve("nl/filamentwiel/core/db")
        dir.mkdirs()
        dir.resolve("Migrations.kt").writeText(out.toString())
    }
}

// Bestanden die de server ook levert: slicer-nabewerkingsscripts en voorbeelddata.
val resourcesOut = layout.buildDirectory.dir("generated/resources")
val copyServerFiles by tasks.registering(Copy::class) {
    from(layout.projectDirectory.dir("../../app/slicer_scripts")) { into("filamentwiel/slicer_scripts") }
    from(layout.projectDirectory.file("../../seed/example.csv")) { into("filamentwiel/seed") }
    into(resourcesOut)
}

kotlin {
    jvm {
        compilerOptions { jvmTarget.set(JvmTarget.JVM_17) }
    }
    sourceSets {
        commonMain {
            kotlin.srcDir(generateMigrations.map { generatedDir.get() })
            dependencies {
                implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
            }
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
        // sqlite-jdbc alleen voor tests en gereedschap op de computer: niet meeleveren in de Android-app.
        jvmMain {
            resources.srcDir(copyServerFiles.map { resourcesOut.get() })
            dependencies {
                compileOnly("org.xerial:sqlite-jdbc:3.50.3.0")
                implementation("io.nayuki:qrcodegen:1.8.0")
            }
        }
        jvmTest.dependencies {
            implementation("org.xerial:sqlite-jdbc:3.50.3.0")
        }
    }
}

tasks.withType<JavaCompile>().configureEach {
    sourceCompatibility = "17"
    targetCompatibility = "17"
}

// Testserver (DevServer in jvmTest): schrijft het classpath weg, zodat scripts/kotlin-server.sh hem
// zonder Gradle kan starten. Zie tests/conftest.py (FW_KOTLIN_URL) en scripts/e2e.sh (E2E_KOTLIN=1).
val devClasspath by tasks.registering {
    val test = kotlin.jvm().compilations.getByName("test")
    dependsOn(test.compileTaskProvider, "jvmTestProcessResources", "jvmProcessResources")
    val out = layout.buildDirectory.file("dev-classpath.txt")
    outputs.file(out)
    doLast {
        val files = test.output.allOutputs.files + test.runtimeDependencyFiles!!.files
        out.get().asFile.writeText(files.joinToString(File.pathSeparator) { it.absolutePath })
    }
}

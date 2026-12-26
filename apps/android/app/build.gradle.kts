import groovy.json.JsonSlurper

plugins { id("com.android.application"); id("org.jetbrains.kotlin.android"); id("org.jetbrains.kotlin.plugin.compose") }
// package.json holds the one version number. Android also needs a whole number that grows: 1.2.3 becomes 10203.
val release = (JsonSlurper().parse(rootProject.file("../../package.json")) as Map<*, *>)["version"] as String
val releaseCode = release.substringBefore('-').split('.').map { it.toInt() }.let { (a, b, c) -> require(b < 100 && c < 100) { "Android needs minor and patch below 100" }; a * 10000 + b * 100 + c }
// The signing key comes from the environment. Without it, a release build is left unsigned.
val keyFile: String? = System.getenv("FIDUCIAL_KEYSTORE")

android {
    namespace = "app.fiducial"
    compileSdk = 36
    defaultConfig { applicationId = "app.fiducial"; minSdk = 26; targetSdk = 36; versionCode = releaseCode; versionName = release }
    signingConfigs { if (keyFile != null) create("release") { storeFile = file(keyFile); storePassword = System.getenv("FIDUCIAL_KEYSTORE_PASSWORD"); keyAlias = "fiducial"; keyPassword = storePassword } }
    buildTypes { release { isMinifyEnabled = false; if (keyFile != null) signingConfig = signingConfigs.getByName("release") } }
    // The font and library licences have to travel with the app.
    sourceSets.getByName("main").assets.srcDir(rootProject.file("../../LICENSES"))
    // The engine and the parts library, made by packages/phone/build.mjs.
    sourceSets.getByName("main").assets.srcDir(rootProject.file("../../dist/phone"))
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    buildFeatures { compose = true; buildConfig = true }
    testOptions { unitTests { isIncludeAndroidResources = true; all { t -> t.systemProperty("robolectric.pixelCopyRenderMode", "hardware"); listOf("fiducial.port", "fiducial.code", "fiducial.shots").forEach { k -> (project.findProperty(k) as String?)?.let { t.systemProperty(k, it) } }; t.outputs.upToDateWhen { false }; t.maxHeapSize = "1536m" } } }
    lint { abortOnError = true; checkReleaseBuilds = false }
}
kotlin { compilerOptions { jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17) } }
dependencies {
    val bom = platform("androidx.compose:compose-bom:2025.10.01"); implementation(bom)
    implementation("androidx.compose.ui:ui"); implementation("androidx.compose.foundation:foundation")
    implementation("androidx.activity:activity-compose:1.11.0"); implementation("androidx.core:core-ktx:1.17.0")
    implementation("androidx.sqlite:sqlite-bundled:2.6.2"); implementation("com.squareup.okhttp3:okhttp:4.12.0"); implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.10.2")
    testImplementation(bom); testImplementation("junit:junit:4.13.2"); testImplementation("org.robolectric:robolectric:4.16")
}

val engine by tasks.registering(Exec::class) {
    description = "Builds the engine that runs on the phone"; workingDir = rootProject.file("../.."); commandLine("node", "packages/phone/build.mjs")
    inputs.files(fileTree(rootProject.file("../../packages")) { include("**/src/**", "phone/*") }, rootProject.file("../../package-lock.json"), rootProject.file("../../data/library.sqlite")); outputs.dir(rootProject.file("../../dist/phone"))
}
tasks.named("preBuild") { dependsOn(engine) }

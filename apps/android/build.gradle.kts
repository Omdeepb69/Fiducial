plugins {
    id("com.android.application") version "8.13.1" apply false
    id("org.jetbrains.kotlin.android") version "2.2.10" apply false
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10" apply false
}
// Lets a full disk be avoided: gradle assembleDebug -PbuildRoot=/some/folder
findProperty("buildRoot")?.let { root -> allprojects { layout.buildDirectory.set(file("$root/${project.name}")) } }

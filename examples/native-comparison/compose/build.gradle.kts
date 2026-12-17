plugins {
    id("com.android.application") version "9.2.0"
    id("org.jetbrains.kotlin.plugin.compose") version "2.2.10"
}

android {
    namespace = "example.passage"
    compileSdk = 36
    defaultConfig {
        minSdk = 26
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
    }
    buildFeatures { compose = true }
    buildTypes {
        create("benchmark") {
            initWith(getByName("release"))
            signingConfig = signingConfigs.getByName("debug")
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
            matchingFallbacks += "release"
        }
    }
}

dependencyLocking { lockAllConfigurations() }

dependencies {
    implementation(platform("androidx.compose:compose-bom:2026.03.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.activity:activity-compose:1.12.4")
    implementation("androidx.lifecycle:lifecycle-viewmodel-ktx:2.10.0")
}

abstract class BundlePassage : DefaultTask() {
    @get:InputFile abstract val source: RegularFileProperty
    @get:OutputDirectory abstract val destination: DirectoryProperty

    @TaskAction fun bundle() {
        source.get().asFile.copyTo(destination.file("passage.json").get().asFile, overwrite = true)
    }
}

androidComponents.onVariants { variant ->
    val fixture = tasks.register<BundlePassage>("bundle${variant.name.replaceFirstChar { it.uppercase() }}Passage") {
        source.set(layout.projectDirectory.file("../shared/passage.json"))
    }
    variant.sources.assets?.addGeneratedSourceDirectory(fixture, BundlePassage::destination)
}

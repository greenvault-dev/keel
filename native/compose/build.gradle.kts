plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "dev.keel.ui"
    compileSdk = 36
    defaultConfig { minSdk = 26 }
    buildFeatures { compose = true }
}

dependencyLocking { lockAllConfigurations() }

dependencies {
    api(platform("androidx.compose:compose-bom:2026.03.00"))
    api("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
}

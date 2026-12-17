pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = "passage"
check(gradle.gradleVersion == "9.4.1") { "Use Gradle 9.4.1" }

include(":keel-compose")
project(":keel-compose").projectDir = file("../../../native/compose")

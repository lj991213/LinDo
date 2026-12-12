plugins { java }

// buildSrc is an independent build and cannot inherit the root repositories.
repositories {
    if (providers.environmentVariable("GITHUB_ACTIONS").orNull == "true") {
        maven("https://maven-central.storage-download.googleapis.com/maven2/")
    }
    mavenCentral()
}

dependencies {
    implementation("org.ow2.asm:asm:9.7.1")
}

java {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
}

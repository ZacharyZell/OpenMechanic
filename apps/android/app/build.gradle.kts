import java.io.File

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val defaultServerUrl = (project.findProperty("OPENMECHANIC_SERVER_URL") as String?)
    ?.trim()
    ?.takeIf { it.isNotEmpty() }
    ?: "http://127.0.0.1:3000"

val escapedDefaultServerUrl = defaultServerUrl
    .replace("\\", "\\\\")
    .replace("\"", "\\\"")

fun resolveSigningSetting(propName: String, envName: String): String? {
    val propVal = (project.findProperty(propName) as String?)?.trim()
    if (!propVal.isNullOrEmpty()) return propVal
    val envVal = System.getenv(envName)?.trim()
    if (!envVal.isNullOrEmpty()) return envVal
    return null
}

val releaseKeystorePath = resolveSigningSetting("OPENMECHANIC_KEYSTORE_PATH", "OPENMECHANIC_KEYSTORE_PATH")
    ?: "${System.getProperty("user.home")}/.openmechanic/android-release.keystore"
val releaseKeystorePassword = resolveSigningSetting("OPENMECHANIC_KEYSTORE_PASSWORD", "OPENMECHANIC_KEYSTORE_PASSWORD")
val releaseKeyAlias = resolveSigningSetting("OPENMECHANIC_KEYALIAS", "OPENMECHANIC_KEY_ALIAS")
    ?: resolveSigningSetting("OPENMECHANIC_KEY_ALIAS", "OPENMECHANIC_KEY_ALIAS")
    ?: "openmechanic"
val releaseKeyPassword = resolveSigningSetting("OPENMECHANIC_KEY_PASSWORD", "OPENMECHANIC_KEY_PASSWORD")
val releaseKeystoreFile = File(releaseKeystorePath)
val hasReleaseSigning = releaseKeystoreFile.isFile &&
    !releaseKeystorePassword.isNullOrEmpty() &&
    !releaseKeyPassword.isNullOrEmpty()

android {
    namespace = "com.openmechanic.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.openmechanic.app"
        minSdk = 26
        targetSdk = 35
        versionCode = 12800
        versionName = "1.28.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        buildConfigField("String", "DEFAULT_SERVER_URL", "\"$escapedDefaultServerUrl\"")
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseKeystoreFile
                storePassword = releaseKeystorePassword
                keyAlias = releaseKeyAlias
                keyPassword = releaseKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
        debug {
            isMinifyEnabled = false
        }
    }

    buildFeatures {
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_21
        targetCompatibility = JavaVersion.VERSION_21
    }

    kotlinOptions {
        jvmTarget = "21"
    }

    testOptions {
        unitTests.isReturnDefaultValues = true
    }
}

kotlin {
    jvmToolchain(21)
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.activity:activity-ktx:1.10.1")

    testImplementation("junit:junit:4.13.2")
}

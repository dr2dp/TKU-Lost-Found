plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "com.example.lostfound"
    compileSdk = 34

    defaultConfig {
        applicationId = "com.example.lostfound"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"

        // ---- SERVER ADDRESS ----
        // Emulator: 10.0.2.2 is your computer. Real phone: use your computer's
        // LAN IP instead, e.g. "http://192.168.1.20:3000"
        buildConfigField("String", "SERVER_URL", "\"http://10.0.2.2:3000\"")
    }

    buildFeatures {
        buildConfig = true
    }

    buildTypes {
        release {
            isMinifyEnabled = false
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
}

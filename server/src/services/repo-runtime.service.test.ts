import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { detectRepoRuntime } from './repo-runtime.service'

describe('detectRepoRuntime (mobile stacks)', () => {
  const dirs: string[] = []

  const makeTemp = (prefix: string) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }

  afterEach(() => {
    while (dirs.length > 0) {
      fs.rmSync(dirs.pop()!, { recursive: true, force: true })
    }
  })

  it('detects Flutter project, applicationId, and integration_test directory', () => {
    const dir = makeTemp('rt-flutter-')
    fs.writeFileSync(
      path.join(dir, 'pubspec.yaml'),
      'name: acme_app\ndependencies:\n  flutter:\n    sdk: flutter\n',
      'utf8',
    )
    fs.mkdirSync(path.join(dir, 'android', 'app'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'android', 'app', 'build.gradle.kts'),
      'android {\n  defaultConfig {\n    applicationId = "com.acme.flutterapp"\n  }\n}\n',
      'utf8',
    )
    fs.mkdirSync(path.join(dir, 'integration_test'), { recursive: true })

    const res = detectRepoRuntime(dir)
    assert.equal(res.exists, true)
    assert.equal(res.source, 'pubspec.yaml')
    assert.equal(res.detected?.role, 'mobile')
    assert.equal(res.detected?.stack, 'flutter')
    assert.equal(res.detected?.buildCmd, 'flutter analyze')
    assert.equal(res.detected?.testCmd, 'flutter test')
    assert.equal(res.detected?.startCmd, 'flutter run')
    assert.equal(res.detected?.readyTimeoutSec, 90)
    assert.equal(res.detected?.mobile?.appId, 'com.acme.flutterapp')
    assert.equal(res.detected?.mobile?.uiTestTool, 'integration_test')
  })

  it('detects Expo and React Native CLI projects with package IDs', () => {
    const expoDir = makeTemp('rt-expo-')
    fs.writeFileSync(
      path.join(expoDir, 'package.json'),
      JSON.stringify({ dependencies: { expo: '^51.0.0', 'react-native': '0.74.0' } }),
      'utf8',
    )
    fs.writeFileSync(
      path.join(expoDir, 'app.json'),
      JSON.stringify({ expo: { android: { package: 'com.acme.expoapp' } } }),
      'utf8',
    )

    const expoRes = detectRepoRuntime(expoDir)
    assert.equal(expoRes.detected?.role, 'mobile')
    assert.equal(expoRes.detected?.stack, 'expo')
    assert.equal(expoRes.detected?.startCmd, 'npx expo run:android')
    assert.equal(expoRes.detected?.testCmd, 'npx jest --watchAll=false')
    assert.equal(expoRes.detected?.mobile?.appId, 'com.acme.expoapp')

    const rnDir = makeTemp('rt-rn-')
    fs.writeFileSync(
      path.join(rnDir, 'package.json'),
      JSON.stringify({ dependencies: { 'react-native': '0.74.5' } }),
      'utf8',
    )
    fs.mkdirSync(path.join(rnDir, 'android', 'app'), { recursive: true })
    fs.writeFileSync(
      path.join(rnDir, 'android', 'app', 'build.gradle'),
      'defaultConfig { applicationId "com.acme.rnapp" }',
      'utf8',
    )

    const rnRes = detectRepoRuntime(rnDir)
    assert.equal(rnRes.detected?.role, 'mobile')
    assert.equal(rnRes.detected?.stack, 'react-native')
    assert.equal(rnRes.detected?.startCmd, 'npx react-native run-android')
    assert.equal(rnRes.detected?.mobile?.appId, 'com.acme.rnapp')
  })

  it('detects .NET MAUI project with target framework and ApplicationId', () => {
    const dir = makeTemp('rt-maui-')
    fs.writeFileSync(
      path.join(dir, 'Acme.Mobile.csproj'),
      `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup>
          <TargetFrameworks>net9.0-android;net9.0-ios</TargetFrameworks>
          <UseMaui>true</UseMaui>
          <ApplicationId>com.acme.maui</ApplicationId>
        </PropertyGroup>
      </Project>`,
      'utf8',
    )

    const res = detectRepoRuntime(dir)
    assert.equal(res.detected?.role, 'mobile')
    assert.equal(res.detected?.stack, 'dotnet-maui')
    assert.equal(res.detected?.buildCmd, 'dotnet build -f net9.0-android')
    assert.equal(res.detected?.startCmd, 'dotnet build -t:Run -f net9.0-android')
    assert.equal(res.detected?.readyTimeoutSec, 120)
    assert.equal(res.detected?.mobile?.appId, 'com.acme.maui')
  })

  it('detects Android Native Kotlin/Java project with gradlew.bat and applicationId', () => {
    const dir = makeTemp('rt-android-')
    fs.writeFileSync(path.join(dir, 'gradlew.bat'), '@echo off\n', 'utf8')
    fs.mkdirSync(path.join(dir, 'app'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'app', 'build.gradle.kts'),
      'android { defaultConfig { applicationId = "com.acme.native" } }',
      'utf8',
    )

    const res = detectRepoRuntime(dir)
    assert.equal(res.detected?.role, 'mobile')
    assert.equal(res.detected?.stack, 'android-native')
    assert.equal(res.detected?.buildCmd, '.\\gradlew.bat assembleDebug')
    assert.equal(res.detected?.testCmd, '.\\gradlew.bat testDebugUnitTest')
    assert.equal(res.detected?.mobile?.appId, 'com.acme.native')
    assert.match(res.detected?.startCmd ?? '', /adb shell monkey -p com\.acme\.native 1/)
  })
})

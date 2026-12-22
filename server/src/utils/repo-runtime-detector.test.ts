import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { detectRepoRuntime, parseJsoncSafe } from './repo-runtime-detector'

describe('repo-runtime-detector (8 stack fixtures)', () => {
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

  it('parses JSONC comments and trailing commas without corrupting URLs', () => {
    const parsed = parseJsoncSafe<{ profiles: { api: { applicationUrl: string } } }>(`{
      // comment line
      "profiles": {
        "api": {
          "applicationUrl": "http://localhost:5000;https://localhost:5001", /* block */
        },
      },
    }`)
    assert.equal(parsed?.profiles.api.applicationUrl, 'http://localhost:5000;https://localhost:5001')
  })

  it('1. detects .NET multi-project solution, skips IIS Express, parses JSONC launchSettings, detects Swagger & tests', () => {
    const dir = makeTemp('det-dotnet-multi-')
    fs.writeFileSync(path.join(dir, 'Erp.sln'), '', 'utf8')
    fs.mkdirSync(path.join(dir, 'src', 'Erp.Core'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'src', 'Erp.Core', 'Erp.Core.csproj'), '<Project Sdk="Microsoft.NET.Sdk" />', 'utf8')

    fs.mkdirSync(path.join(dir, 'src', 'Erp.AdminWeb', 'Properties'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'src', 'Erp.AdminWeb', 'Erp.AdminWeb.csproj'),
      '<Project Sdk="Microsoft.NET.Sdk.Web" />',
      'utf8',
    )
    fs.writeFileSync(
      path.join(dir, 'src', 'Erp.AdminWeb', 'Properties', 'launchSettings.json'),
      `{
        "profiles": {
          "IIS Express": { "commandName": "IISExpress", "applicationUrl": "http://localhost:12345" },
          "AdminWeb": { "commandName": "Project", "applicationUrl": "https://localhost:7100;http://localhost:5100", }
        }
      }`,
      'utf8',
    )

    fs.mkdirSync(path.join(dir, 'src', 'Erp.Api', 'Properties'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'src', 'Erp.Api', 'Erp.Api.csproj'),
      '<Project Sdk="Microsoft.NET.Sdk.Web"><ItemGroup><PackageReference Include="Swashbuckle.AspNetCore" /></ItemGroup></Project>',
      'utf8',
    )
    fs.writeFileSync(
      path.join(dir, 'src', 'Erp.Api', 'Properties', 'launchSettings.json'),
      `{
        // Local Kestrel profiles
        "profiles": {
          "IIS Express": { "commandName": "IISExpress", "applicationUrl": "http://localhost:9999" },
          "Erp.Api": {
            "commandName": "Project",
            "applicationUrl": "https://localhost:7001;http://localhost:5001",
            "launchUrl": "swagger",
          },
        }
      }`,
      'utf8',
    )

    fs.mkdirSync(path.join(dir, 'tests', 'Erp.Tests'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'tests', 'Erp.Tests', 'Erp.Tests.csproj'),
      '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><PackageReference Include="xunit" /><PackageReference Include="Microsoft.NET.Test.Sdk" /></ItemGroup></Project>',
      'utf8',
    )

    const res = detectRepoRuntime(dir)
    assert.equal(res.exists, true)
    assert.equal(res.source, 'Erp.sln')
    assert.equal(res.detected?.role, 'backend')
    assert.equal(res.detected?.stack, 'dotnet')
    assert.equal(res.detected?.packageManager, 'dotnet')
    assert.equal(res.detected?.hasUnitTests, true)
    assert.equal(res.detected?.buildCmd, 'dotnet build "Erp.sln"')
    assert.equal(res.detected?.testCmd, 'dotnet test "Erp.sln" --verbosity minimal')
    assert.equal(res.detected?.startupProjectPath, 'src/Erp.Api/Erp.Api.csproj')
    assert.equal(res.detected?.launchProfile, 'Erp.Api')
    assert.equal(res.detected?.startCmd, 'dotnet run --project "src/Erp.Api/Erp.Api.csproj" --launch-profile "Erp.Api" --no-launch-browser')
    assert.equal(res.detected?.healthUrl, 'http://localhost:5001/swagger/index.html')
    assert.equal(res.candidates?.length, 2)
    assert.equal(res.candidates?.[0]?.name, 'Erp.Api')
    assert.equal(res.candidates?.[1]?.name, 'Erp.AdminWeb')
  })

  it('2. detects .NET Web API without unit test project and leaves testCmd empty', () => {
    const dir = makeTemp('det-dotnet-notest-')
    fs.mkdirSync(path.join(dir, 'Billing.Api'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'Billing.Api', 'Billing.Api.csproj'), '<Project Sdk="Microsoft.NET.Sdk.Web" />', 'utf8')
    // Ensure bin/obj are ignored even if containing stray csproj
    fs.mkdirSync(path.join(dir, 'bin', 'FakeTests'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'bin', 'FakeTests', 'Fake.Tests.csproj'), '<PackageReference Include="xunit" />', 'utf8')

    const res = detectRepoRuntime(dir)
    assert.equal(res.detected?.stack, 'dotnet')
    assert.equal(res.detected?.hasUnitTests, false)
    assert.equal(res.detected?.testCmd, undefined)
    assert.equal(res.detected?.buildCmd, 'dotnet build "Billing.Api/Billing.Api.csproj"')
    assert.equal(res.detected?.startCmd, 'dotnet run --project "Billing.Api/Billing.Api.csproj" --no-launch-browser')
  })

  it('3. detects Angular repo with angular.json port, proxy.conf.json, and non-watch Karma command', () => {
    const dir = makeTemp('det-angular-')
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      scripts: { build: 'ng build', start: 'ng serve', test: 'ng test' },
      dependencies: { '@angular/core': '^17.3.0' },
      devDependencies: { karma: '^6.4.0' },
    }), 'utf8')
    fs.writeFileSync(path.join(dir, 'angular.json'), JSON.stringify({
      defaultProject: 'portal',
      projects: {
        portal: {
          projectType: 'application',
          architect: {
            serve: {
              options: { port: 4300, ssl: false, proxyConfig: 'proxy.conf.json' },
            },
          },
        },
      },
    }), 'utf8')
    fs.writeFileSync(path.join(dir, 'proxy.conf.json'), JSON.stringify({
      '/api': { target: 'http://localhost:5001', secure: false },
    }), 'utf8')

    const res = detectRepoRuntime(dir)
    assert.equal(res.detected?.role, 'frontend')
    assert.equal(res.detected?.stack, 'angular')
    assert.equal(res.detected?.proxyConfigPath, 'proxy.conf.json')
    assert.equal(res.detected?.testCmd, 'npx ng test --watch=false --browsers=ChromeHeadless')
    assert.equal(res.detected?.startCmd, 'npx ng serve --port 4300 --open=false')
    assert.equal(res.detected?.healthUrl, 'http://localhost:4300')
    assert.equal(res.detected?.readyTimeoutSec, 60)
    assert.match(res.detected?.notes ?? '', /http:\/\/localhost:5001/)
  })

  it('4. detects React Vite repo with custom port from vite.config.ts and Vitest non-watch', () => {
    const dir = makeTemp('det-vite-')
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n', 'utf8')
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      scripts: { dev: 'vite', build: 'vite build', test: 'vitest' },
      dependencies: { react: '^18.3.0' },
      devDependencies: { vite: '^6.0.0', vitest: '^2.0.0' },
    }), 'utf8')
    fs.writeFileSync(
      path.join(dir, 'vite.config.ts'),
      `export default { server: { port: 5179, proxy: { '/api': 'http://localhost:5000' } } }\n`,
      'utf8',
    )

    const res = detectRepoRuntime(dir)
    assert.equal(res.detected?.role, 'frontend')
    assert.equal(res.detected?.stack, 'react-vite')
    assert.equal(res.detected?.packageManager, 'pnpm')
    assert.equal(res.detected?.testCmd, 'npx vitest run')
    assert.equal(res.detected?.healthUrl, 'http://localhost:5179')
    assert.equal(res.detected?.proxyConfigPath, 'vite.config.ts')
  })

  it('5. detects React CRA repo, reads ONLY PORT= from .env, never leaks secrets, and forces non-watch', () => {
    const dir = makeTemp('det-cra-')
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      scripts: { start: 'react-scripts start', build: 'react-scripts build', test: 'react-scripts test' },
      dependencies: { react: '^18.2.0', 'react-scripts': '5.0.1' },
    }), 'utf8')
    fs.writeFileSync(
      path.join(dir, '.env'),
      'API_SECRET_TOKEN=NEVER_EXPOSE_9988\nDATABASE_URL=postgres://u:p@db/app\nPORT=3123\n',
      'utf8',
    )

    const res = detectRepoRuntime(dir)
    const serialized = JSON.stringify(res)
    assert.equal(res.detected?.role, 'frontend')
    assert.equal(res.detected?.stack, 'react-cra')
    assert.equal(res.detected?.healthUrl, 'http://localhost:3123')
    assert.equal(res.detected?.testCmd, 'npm test -- --watchAll=false')
    assert.match(res.detected?.notes ?? '', /\$env:BROWSER="none"/)
    assert.equal(serialized.includes('NEVER_EXPOSE_9988'), false)
    assert.equal(serialized.includes('DATABASE_URL'), false)
    assert.equal(serialized.includes('postgres://'), false)
  })

  it('6. detects Flutter mobile project with applicationId and integration_test', () => {
    const dir = makeTemp('det-flutter-')
    fs.writeFileSync(path.join(dir, 'pubspec.yaml'), 'name: app\ndependencies:\n  flutter:\n    sdk: flutter\n', 'utf8')
    fs.mkdirSync(path.join(dir, 'android', 'app'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'android', 'app', 'build.gradle.kts'),
      'defaultConfig { applicationId = "com.example.flutterapp" }',
      'utf8',
    )
    fs.mkdirSync(path.join(dir, 'integration_test'), { recursive: true })

    const res = detectRepoRuntime(dir)
    assert.equal(res.detected?.role, 'mobile')
    assert.equal(res.detected?.stack, 'flutter')
    assert.equal(res.detected?.packageManager, 'flutter')
    assert.equal(res.detected?.mobile?.appId, 'com.example.flutterapp')
    assert.equal(res.detected?.mobile?.uiTestTool, 'integration_test')
    assert.equal(res.detected?.readyTimeoutSec, 90)
  })

  it('7. detects Expo / React Native mobile project with android package', () => {
    const dir = makeTemp('det-expo-')
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({
      dependencies: { expo: '^52.0.0', 'react-native': '0.76.0' },
    }), 'utf8')
    fs.writeFileSync(path.join(dir, 'app.json'), JSON.stringify({
      expo: { android: { package: 'com.example.expo' } },
    }), 'utf8')

    const res = detectRepoRuntime(dir)
    assert.equal(res.detected?.role, 'mobile')
    assert.equal(res.detected?.stack, 'expo')
    assert.equal(res.detected?.startCmd, 'npx expo run:android')
    assert.equal(res.detected?.testCmd, 'npx jest --watchAll=false')
    assert.equal(res.detected?.mobile?.appId, 'com.example.expo')
  })

  it('8. detects .NET MAUI mobile project with Android TFM and ApplicationId', () => {
    const dir = makeTemp('det-maui-')
    fs.writeFileSync(
      path.join(dir, 'Field.Mobile.csproj'),
      `<Project Sdk="Microsoft.NET.Sdk">
        <PropertyGroup>
          <TargetFrameworks>net9.0-android;net9.0-ios</TargetFrameworks>
          <UseMaui>true</UseMaui>
          <ApplicationId>com.example.field</ApplicationId>
        </PropertyGroup>
      </Project>`,
      'utf8',
    )

    const res = detectRepoRuntime(dir)
    assert.equal(res.detected?.role, 'mobile')
    assert.equal(res.detected?.stack, 'dotnet-maui')
    assert.equal(res.detected?.packageManager, 'dotnet')
    assert.equal(res.detected?.buildCmd, 'dotnet build -f net9.0-android')
    assert.equal(res.detected?.startCmd, 'dotnet build -t:Run -f net9.0-android')
    assert.equal(res.detected?.hasUnitTests, false)
    assert.equal(res.detected?.testCmd, undefined)
    assert.equal(res.detected?.mobile?.appId, 'com.example.field')
  })
})

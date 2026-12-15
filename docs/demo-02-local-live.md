# Demo 0.2 native local LIVE on Windows

Use a disposable Windows profile or VM for acceptance. From the repository root,
with Node, the frontend dependencies and the backend Python environment already
available, run:

```powershell
# Optional if the Python postgresql_binaries package is installed
$env:FLUXUS_PG_BIN = 'C:\path\to\PostgreSQL\16\bin'
py -3 deploy/local_live.py init
py -3 deploy/local_live.py build
py -3 deploy/local_live.py start
```

The launcher serves [local LIVE](https://127.0.0.1:3288/login). It migrates the
private database through Alembic head, starts the existing worker with two lanes,
and serves the Webpack standalone build and FastAPI under one HTTPS origin.
PostgreSQL 45436, Next.js 3286 and FastAPI 3289 also bind to loopback.
The Webpack loopback build uses `NEXT_PUBLIC_ALLOW_INSECURE_API=1` to pass the
build-time origin guard. Browser and Desktop still validate TLS.

In the disposable Windows profile, trust only `local-ca.cer` emitted by
`init`. Compare its SHA-256 certificate fingerprint with the value emitted
by `init` before importing it. Inspect the separate `loopback.cer` and verify
its issuer and IP SAN `127.0.0.1`. Both certificates expire after 90 days.
The CA key is generated in memory and discarded. Keep `loopback.key` private.
Stop if the browser or enterprise policy rejects the connection. Probe with
normal certificate and hostname validation:

```powershell
curl.exe --cacert "$env:LOCALAPPDATA\FluxusLocalLive\local-ca.cer" https://127.0.0.1:3288/api/v1/readiness
```

Open **Register**, retrieve the verification link from the newest account
message in `%LOCALAPPDATA%\FluxusLocalLive\outbox`, and open it in the same
profile. The outbox is local test delivery. Its files contain one-time links.
Keep the entire state directory private. Restart with the same directory to
retain the database, encryption key and TLS identity. Do not reuse a shared
directory. Advanced rehearsals can set `FLUXUS_LOCAL_LIVE_STATE` to a
separate private directory in both shells.

Stop from another shell with `py -3 deploy/local_live.py stop` and wait for
the launcher to exit. Close or pause runs that need Desktop before shutdown.
Rebuild after changing frontend source or building another application mode.

## Проверка установленного клиента с тестовым провайдером

### Управление существующим стендом

На машине приёмки откройте PowerShell от `Ayan` в корне репозитория:

```powershell
.\deploy\local-live-fixture.ps1 start
.\deploy\local-live-fixture.ps1 status
.\deploy\local-live-fixture.ps1 stop
```

`start` запускает задачу Планировщика Windows с ограниченными правами
из существующего каталога `%LOCALAPPDATA%\FluxusDesktopFixture`.
При отсутствующей БД восстановление завершается ошибкой. Задача использует
сертификат из `%LOCALAPPDATA%\FluxusFinalAcceptance` и адрес
`https://127.0.0.1:3288`. Окно PowerShell можно закрыть. Для переключения
на `FluxusTest` оставьте `Ayan` вошедшим в систему. После выхода из
`Ayan` или перезагрузки запустите задачу снова. Пароль для задачи не сохраняется.

`status` проверяет frontend, HTTPS API, readiness PostgreSQL и свежий heartbeat
worker. `stop` даёт worker завершить работу перед остановкой PostgreSQL.
Журналы хранятся в закрытом каталоге fixture, в `fixture-service.log` и
`postgres.log`. Параметры `-State` и `-TlsState` нужны, если каталоги расположены
в другом месте.

### Создание отдельного fixture для новой приёмки

Если обычный локальный LIVE уже работает, остановите его перед запуском
проверки. Оба запуска используют один loopback-порт. Укажите два отдельных
закрытых каталога. Тестовый запуск использует существующий сертификат
и отдельную PostgreSQL, outbox и cookie. В API и worker подключается
тестовый HTTP-транспорт без выхода к OpenRouter.

```powershell
$env:FLUXUS_LOCAL_LIVE_TLS_STATE = "$env:LOCALAPPDATA\FluxusLocalLive"
$env:FLUXUS_LOCAL_LIVE_STATE = "$env:LOCALAPPDATA\FluxusDesktopFixture"
py -3 deploy/local_live.py start-fixture
```

Проверьте сообщение `deterministic fixture ready` в консоли. Из профиля
`FluxusTest` откройте установленный Fluxus, зарегистрируйте синтетический
аккаунт, подтвердите его через тестовый outbox и войдите в Desktop.
Создайте первый бизнес обычной формой. В **Models & Providers** выберите
**OpenRouter**, имя `Desktop acceptance fixture`, тестовое значение
`fixture-desktop-acceptance` и модель `fixture/desktop-acceptance`. Проверьте
**Test and discover models** и назначьте модель по умолчанию.

Создайте и отредактируйте предложение в **Business Architect**. После
подтверждения повторите конфигурацию тестового провайдера в новом бизнесе,
поскольку подключение связано с конкретным бизнесом. Создайте агента
`Cohort Analyst` с разрешением предложить создание файла. В **Ask Fluxus**
обсудите сравнение когорт A (21 из 35) и B (27 из 40), откройте режим **PLAN**
и сохраните план. В меню **Fluxus → Project workspace…** зарегистрируйте
Desktop и выдайте разрешение на предлагаемые записи. Запустите локальный
runtime, затем подтвердите **Start** проекта и предложенную запись.

Ожидаемый файл `outputs/cohort-comparison.md` содержит 60%, 67.5% и разницу
7.5 процентных пункта. Проверьте сам файл и операцию в истории. Запишите
SHA-256 файла до перезапуска и после удаления из Windows Settings. Используйте
путь, показанный в Project workspace. Оставьте каталог проекта на месте.
Остановите тестовый стенд командой `stop` из второго окна с тем же значением
`FLUXUS_LOCAL_LIVE_STATE`.

## Изолированный профиль Windows

Используйте отдельную VM, если она доступна. В VM запустите весь стенд внутри
гостевой Windows. При проверке в отдельном профиле на этом ПК оставьте локальный
LIVE запущенным во время переключения пользователя.

1. Только после отдельного разрешения владельца запустите 64-битный
   PowerShell от администратора и создайте стандартного пользователя.

   ```powershell
   $password = Read-Host 'Пароль для временного профиля FluxusTest' -AsSecureString
   New-LocalUser -Name 'FluxusTest' -Password $password
   $users = Get-LocalGroup -SID 'S-1-5-32-545'
   Add-LocalGroupMember -Group $users.Name -Member 'FluxusTest'
   Remove-Variable password
   ```

2. Передайте в профиль только установщик, SHA-256 и два публичных сертификата
   (`local-ca.cer` и `loopback.cer`). Не переносите ключ, outbox или PostgreSQL.
   Войдите как `FluxusTest`, запустите обычный PowerShell 7 в папке с файлами
   и проверьте отпечатки, издателя и IP SAN. Сравните SHA-256 с выводом `init`.

   ```powershell
   $certType = [System.Security.Cryptography.X509Certificates.X509Certificate2]
   $sha256 = [System.Security.Cryptography.HashAlgorithmName]::SHA256
   $ca = $certType::CreateFromPemFile((Resolve-Path '.\local-ca.cer').Path)
   $leaf = $certType::CreateFromPemFile((Resolve-Path '.\loopback.cer').Path)
   $ca.GetCertHashString($sha256)
   $leaf.GetCertHashString($sha256)
   $ca.Subject
   $leaf.Issuer
   $leaf.Extensions | Where-Object { $_.Oid.Value -eq '2.5.29.17' } |
     ForEach-Object { $_.Format($true) }
   ```

3. Только после отдельного разрешения на доверие, в том же временном профиле
   установите публичный CA и проверьте цепочку. Откройте
   [страницу входа](https://127.0.0.1:3288/login) в браузере и убедитесь, что
   предупреждения сертификата отсутствуют.

   ```powershell
   if ($env:USERNAME -ne 'FluxusTest') { throw 'Нужен профиль FluxusTest' }
   certutil.exe -user -addstore Root '.\local-ca.cer'
   certutil.exe -user -verify '.\loopback.cer'
   ```

4. После приёмки удалите только этот CA из временного профиля. Не удаляйте
   профиль, пока нужны доказательства приёмки и сохранённые рабочие файлы.

   ```powershell
   if ($env:USERNAME -ne 'FluxusTest') { throw 'Нужен профиль FluxusTest' }
   certutil.exe -user -delstore Root $ca.Thumbprint
   ```

## Owner acceptance

1. Check the installer SHA-256, install in the disposable profile and launch
   from Start. Follow the [Windows checklist](demo-02-release-notes.md#build-and-verify-windows-x64).
2. Register through Fluxus. Enter the provider key in **Settings → Models &
   Providers** after the model and the total spending allowance are approved.
   For managed execution, place approved operator rates in `tariffs.json`
   inside the private state directory and restart. The API and worker read
   the same catalog. Candidate catalog for the proposed $0.50 rehearsal:

   ```json
   [{"provider":"openrouter","model":"deepseek/deepseek-v4-flash-0731","input_per_1k":"0.00010","output_per_1k":"0.00030"}]
   ```

3. Use Business Architect, review and edit the business proposal, then confirm
   it. Set the business limit and configure individual agent models, budgets
   and workspace permissions. Register Desktop and initialize the managed
   workspace. Follow the [synthetic case and evidence checklist](demo-02-provider-acceptance.md).
4. Use **ASK** for discussion and **PLAN** to request and revise the plan.
   Review and explicitly start in **AGENT** mode. Inspect approved writes,
   actual files, authoritative attempt history, the report and Brain provenance.
   Continue the same project from its chat and verify the prior cycle remains.
5. Stop and restart the stack and Desktop. Verify conversation, session, file
   hashes, results and Brain source links. Uninstall within the disposable
   profile and confirm the workspace files remain byte-for-byte identical.

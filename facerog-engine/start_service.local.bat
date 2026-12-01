@echo off
rem Local development copy of start_service.bat (that one has the server's paths and port 8100).
rem Port 8000 = frontend faceEngineBaseUrl and API FaceEngine:BaseUrl in local dev.
cd /d "%~dp0"

".venv\Scripts\python.exe" -m uvicorn app.main:app --host 127.0.0.1 --port 8000

"""Native managed service: Gunicorn serves the API, Admin and Django static files."""
import os

port = os.environ.get('PORT', '8080')
if not port.isascii() or not port.isdecimal() or not 1 <= int(port) <= 65535:
    raise ValueError('PORT must be a valid service port.')
bind = '0.0.0.0:' + port
workers = 1
worker_class = 'gthread'
threads = 4
timeout = 60
graceful_timeout = 30
# Django handles only the verified standard scheme header. Gunicorn must not
# independently interpret forwarded scheme headers from arbitrary peers.
forwarded_allow_ips = ''
secure_scheme_headers = {}
accesslog = None
errorlog = '-'
# Include bind/worker lifecycle events without debug configuration dumps.
loglevel = 'info'
capture_output = False


def post_worker_init(worker):
    # Only the existing Render API service needs the housing-only fallback.
    # Other deployment targets retain their explicitly managed workers.
    if os.environ.get('RENDER') == 'true':
        from django.conf import settings
        if not settings.DAWANA_WEBSITE_ONLY and not settings.DIC_BACKGROUND_WORKER_ENABLED:
            from dic.housing_runtime import start_housing_loop
            worker.dic_housing_stop, worker.dic_housing_thread = start_housing_loop()


def worker_exit(server, worker):
    stopped = getattr(worker, 'dic_housing_stop', None)
    if stopped is not None:
        stopped.set()
        worker.dic_housing_thread.join(timeout=2)

"""Exact, credential-free CORS exception for the public exam-only entry."""
import os

from django.http import HttpResponse, JsonResponse
from django.utils.cache import patch_vary_headers

PATH = "/api/v1/dic/exam-only-entry/"


class ExamOnlyCorsMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        if request.path != PATH:
            return self.get_response(request)
        origin = request.headers.get("Origin")
        allowed = os.environ.get("DIC_MADAAR_PLAYER", "").rstrip("/")
        # Never add the Madaar origin to general credentialed API CORS.
        trusted = allowed == "https://madaar.pages.dev" and origin == allowed
        if origin and not trusted:
            response = JsonResponse({"detail": "Exam entry unavailable."}, status=403)
        elif request.method == "OPTIONS":
            if (not trusted or request.headers.get("Access-Control-Request-Method") != "POST"
                    or any(header.strip().lower() != "content-type" for header in
                           request.headers.get("Access-Control-Request-Headers", "").split(",") if header.strip())):
                response = HttpResponse(status=403)
            else:
                response = HttpResponse(status=204)
                response["Access-Control-Allow-Methods"] = "POST"
                response["Access-Control-Allow-Headers"] = "Content-Type"
                response["Access-Control-Max-Age"] = "300"
        else:
            response = self.get_response(request)
        # Strip any broad CorsMiddleware defaults, even for an allowed origin.
        for key in tuple(response.headers):
            if key.lower().startswith("access-control-"):
                if request.method != "OPTIONS" or key.lower() not in (
                    "access-control-allow-methods", "access-control-allow-headers", "access-control-max-age"):
                    del response[key]
        if trusted:
            response["Access-Control-Allow-Origin"] = allowed
        patch_vary_headers(response, ("Origin", "Access-Control-Request-Method", "Access-Control-Request-Headers"))
        response["Cache-Control"] = "private, no-store, max-age=0"
        return response

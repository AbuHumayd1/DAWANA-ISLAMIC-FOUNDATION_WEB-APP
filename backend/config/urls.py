from django.contrib import admin
from django.conf import settings
from django.urls import include, path

from dic_competitions.urls import official_patterns
from dic_presentations.urls import camper_patterns as presentation_camper_patterns
from dic_competitions.views import CamperKahootView, CamperQuranView
from dic.operations import operations_dashboard
from dic.production_inspection import production_inspection
from dic.production_population import production_population


urlpatterns = [
    path(
        "admin/dic/production-populate/",
        admin.site.admin_view(production_population),
        name="dic2026_production_population",
    ),
    path(
        "admin/dic/production-inspection/",
        admin.site.admin_view(production_inspection),
        name="dic2026_production_inspection",
    ),
    path(
        "admin/dic/operations/",
        admin.site.admin_view(operations_dashboard),
        name="dic_operations_dashboard",
    ),
    path("admin/", admin.site.urls),
    path("api/v1/dic/operations/", include(official_patterns)),
    path("api/v1/dic/participant/quran/", CamperQuranView.as_view()),
    path("api/v1/dic/participant/kahoot/", CamperKahootView.as_view()),
    path("api/v1/dic/competitions/", include("dic_competitions.urls")),
    path("api/v1/dic/", include("dic_gratitude.urls")),
    path("api/v1/dic/presentations/", include("dic_presentations.urls")),
    path("api/v1/dic/participant/presentations/", include(presentation_camper_patterns)),
    path("api/v1/dic/", include("dic.urls")),
    path("api/v1/foundation/", include("dic.foundation_urls")),
    path("api/v1/", include("health.urls")),
]

if getattr(settings, "STAGING_DIC_TESTER_ACCESS_AVAILABLE", False):
    from .staging_tester_views import TesterLoginView, TesterLogoutView

    urlpatterns += [
        path("api/v1/dic/tester-access/login/", TesterLoginView.as_view(), name="staging-tester-login"),
        path("api/v1/dic/tester-access/logout/", TesterLogoutView.as_view(), name="staging-tester-logout"),
    ]


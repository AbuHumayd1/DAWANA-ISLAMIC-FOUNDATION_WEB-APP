from django.urls import path
from .views import Library, Detail, File
urlpatterns=[]
for scope in ('public','camper','manage'):
    urlpatterns += [
        path(scope+'/',Library.as_view(),{'scope':scope}),
        path(scope+'/<uuid:pk>/',Detail.as_view(),{'scope':scope}),
        path(scope+'/<uuid:pk>/files/<str:kind>/',File.as_view(),{'scope':scope}),
    ]

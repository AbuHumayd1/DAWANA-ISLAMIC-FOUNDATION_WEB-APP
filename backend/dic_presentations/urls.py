from django.urls import path
from .views import Library, Detail, File, PublicEdge
urlpatterns=[]
for scope in ('public','manage'):
    urlpatterns += [
        path(scope+'/',Library.as_view(),{'scope':scope}),
        path(scope+'/<uuid:pk>/',Detail.as_view(),{'scope':scope}),
        path(scope+'/<uuid:pk>/files/<str:kind>/',File.as_view(),{'scope':scope}),
    ]

camper_patterns=[path('',Library.as_view(),{'scope':'camper'}),path('<uuid:pk>/',Detail.as_view(),{'scope':'camper'}),path('<uuid:pk>/files/<str:kind>/',File.as_view(),{'scope':'camper'})]

urlpatterns += [path('public/<uuid:pk>/edge/<str:kind>/',PublicEdge.as_view())]

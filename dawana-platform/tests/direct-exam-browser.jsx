import React from 'react'
import { createRoot } from 'react-dom/client'
import CamperExams from '../src/components/dic/CamperExams.jsx'
import ExamRoster from '../src/components/operations/ExamRoster.jsx'
const params = new URLSearchParams(location.search)
const page = params.get('page')
createRoot(document.getElementById('root')).render(page === 'staff'
  ? <ExamRoster/> : <main className="cp-experience" data-theme={params.get("theme") || "light"}><CamperExams item={7} name="Synthetic Camper"/></main>)

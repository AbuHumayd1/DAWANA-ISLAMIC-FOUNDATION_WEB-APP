import React from 'react'
import { createRoot } from 'react-dom/client'
import CamperExams from '../src/components/dic/CamperExams.jsx'
import ExamRoster from '../src/components/operations/ExamRoster.jsx'
const page = new URLSearchParams(location.search).get('page')
createRoot(document.getElementById('root')).render(page === 'staff'
  ? <ExamRoster/> : <CamperExams item={7} name="Synthetic Camper"/>)

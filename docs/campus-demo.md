# Private campus simulation

From the project directory, start MongoDB and run these commands against your existing local configuration.

```powershell
npm run seed:demo
npm run build
npm start
```

Open Campus placements with a verified student account. Select **Start demo**. The shared template in `campusDemo` contains only fictional details. Each student has one separate document keyed by authenticated user ID. Reseeding replaces the template only. Existing demo sessions keep their dates, bookings and read states. **Reset Demo Data** recreates your session from the latest template using today's date in the browser timezone. **Hide demo** removes the overlay and keeps your progress.

## Test walkthrough

1. Open the dashboard in a second tab. The initial demo adds seven applications, one upcoming interview, one offer and four Due Now items to your personal totals. These include the TCS registration, an assessment, an interview and the HCL offer.
2. Open the **TCS Systems Engineer** card by keyboard or mouse. Save it and filter by Saved. Confirm registration. The due registration disappears, Total Applications rises by one and a confirmation arrives. Open the same card again to track it. Check Amazon Software Development Engineer for a CGPA cutoff and TCS Quality Engineer for closed registration.
3. In the TCS application, use **Simulate** to advance to shortlist, assessment, interview, selection and offer. Follow the corresponding messages and watch the dashboard change. Use the Capgemini application to test withdrawal. Withdrawn registrations remain in Closed history.
4. Select **Simulate new drive** to publish the extra HCL platform engineering role. Check the ticker and unread count. Pause the ticker, open an announcement and use Escape to exit. Search Drive Messages for Wipro, open the rescheduled interview, star it, archive it, then restore it from Archived. Mark all as read, reload and sign back in.
5. Search the application list by company. Demo items appear first on page one. The editable Kanban board, exports, real campus conversations, reminder workers and recruiter workflows stay separate.

## Automated checks

`npm test` includes the demo API test and requires a MongoDB test database. The default is localhost port 27017, database shortlane_test. The test fixture creates uniquely prefixed collections.

For the optional browser test, install Chrome. The locked development dependencies include playwright-core.

```powershell
npm run build
npm run test:campus
```

## Company marks

The fictional scenarios imply no sponsorship or active vacancies. Local logo assets were retrieved from Wikimedia for identification. Original source pages and usage information follow.

- [tcs.svg](https://commons.wikimedia.org/wiki/File:Tcs-logo-1.svg)
- [infosys.svg](https://commons.wikimedia.org/wiki/File:Infosys_logo.svg)
- [wipro.svg](https://commons.wikimedia.org/wiki/File:Wipro_new_logo.svg)
- [accenture.svg](https://commons.wikimedia.org/wiki/File:Accenture.svg)
- [cognizant.svg](https://commons.wikimedia.org/wiki/File:Cognizant_logo_2022.svg)
- [capgemini.svg](https://en.wikipedia.org/wiki/File:Capgemini_New_logo.svg)
- [deloitte.svg](https://commons.wikimedia.org/wiki/File:Logo_of_Deloitte.svg)
- [amazon.svg](https://commons.wikimedia.org/wiki/File:Amazon_logo.svg)
- [tech.svg](https://commons.wikimedia.org/wiki/File:TM_Logo_Color_Pos_RGB.svg)
- [hcl.svg](https://commons.wikimedia.org/wiki/File:HCLTech-new-logo.svg)

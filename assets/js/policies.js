/* The policies page: one policy at a time, with its calculator, price build-up and route into the model.
   All arithmetic is in policy-costs.js. */
(function () {
  'use strict';
  const C = window.PolicyCosts, { PRICE, START, build } = C;

  const num = (v, d = 0) => v.toLocaleString('en-AU', { minimumFractionDigits: d, maximumFractionDigits: d });
  const money = (v, d = 0) => 'A$' + num(v, d);
  const cents = (v) => money(v, Number.isInteger(v) ? 0 : 2);
  const pct = (v, d = 1) => num(v * 100, d) + '%';
  const drop = (m) => pct(1 - m, 1 - m < 0.001 && m < 1 ? 4 : 2);
  const link = (url, text) => `<a href="${url}" target="_blank" rel="noopener">${text}</a>`;

  const NSW_PAY = 'https://www.health.nsw.gov.au/careers/conditions/Documents/health-services-union-attachments/hsu-pay-rates-2026.pdf';
  const SRC = {
    cpi: link('https://www.abs.gov.au/statistics/economy/price-indexes-and-inflation/consumer-price-index-australia/sep-2026/6401017.xlsx', 'ABS consumer price index, Australia'),
    nmhspf: link('https://www.aihw.gov.au/getmedia/af9186fe-5142-44dd-9fe5-516441f75802/technical-appendices-for-the-nmhspf-v4-4.pdf#page=99', 'AIHW planning framework appendices, p. 99'),
    ausppm: link('https://lifeinmind.org.au/research/the-australian-suicide-prevention-planning-model', 'Australian Suicide Prevention Planning Model (AuSPPM)'),
    super: link('https://www.ato.gov.au/tax-rates-and-codes/key-superannuation-rates-and-thresholds/super-guarantee', 'Australian Taxation Office, 2026–27 rate'),
    page: link('https://doi.org/10.1177/0004867418767315', 'Page et al. 2018'),
    notice: link('https://www.health.nsw.gov.au/Performance/Documents/western-sydney-notice.pdf#page=1', 'NSW Health, Western Sydney funding 2026–27'),
    budget: link('https://www.health.nsw.gov.au/mentalhealth/pages/budget.aspx', 'NSW Health, mental health budget'),
    isaacs: link('https://researchmgt.monash.edu/ws/portalfiles/portal/263209202/234987379_oa.pdf#page=3', 'Isaacs et al. 2018, Table 1, p. 588'),
    mcfall: link('https://psychiatryonline.org/doi/full/10.1176/appi.ps.51.3.369', 'McFall et al. 2000 (United States)'),
  };
  const OWN = 'Study assumption';

  const budget = (value, step) => ({ id: 'budget', label: 'Budget for the year (A$)', value, min: 0, max: C.ANNUAL_BUDGET, step });

  const POLICIES = [
    {
      id: 'beds', sandbox: 'Sec_Service_Capacity_Increases_Off_On', name: 'Psychiatric beds', short: 'per bed per year', firm: true, price: PRICE.beds,
      lead: 'Pays to staff and run extra inpatient beds for people who need hospital care.',
      inputs: [{ id: 'units', label: 'Beds added this year', value: 5, min: 0, max: 60, step: 1 }],
      run: (v, p) => { const r = C.beds(v, p); return { cost: r.cost, rows: [['Beds in the region by year end', `${START.beds} → ${num(r.beds)}`]], model: [['Extra secondary places per year', num(v.units)]] }; },
      eq: ['Price = (admitted care funding + standalone hospital funding) ÷ available beds', `(58,900,000 + 86,182,000) ÷ 313 = ${money(build.bedPrice(), 2)}, charged as A$463,521`],
      table: [
        ['Admitted mental health care, 2026–27', 'A$58,900,000', SRC.notice],
        ['Standalone mental health hospitals, 2026–27', 'A$86,182,000', SRC.notice],
        ['Beds available on average, 2025–26', '313', link('https://www.health.nsw.gov.au/annualreport/Publications/2026/appendix.pdf#page=61', 'NSW Health annual report, Appendix 4')],
      ],
      model: 'New beds open evenly over the 52 weeks and add to secondary care capacity. The year is paid in full at the start.',
      notes: ['The price is the average running cost of existing beds. Building new wards is not included.', 'All standalone hospital funding is counted as inpatient care, which is a study choice.', 'Keeping these beds open in later years costs the same amount again each year.'],
    },
    {
      id: 'staff', sandbox: 'Non_Sec_Service_Capacity_Increases_Off_On', name: 'Community treatment staff', short: 'per full-time position per year', firm: true, price: PRICE.staff,
      lead: 'Pays for extra full-time practitioners who treat people outside hospital.',
      inputs: [{ id: 'units', label: 'Full-time positions added this year', value: 5, min: 0, max: 130, step: 1 }],
      run: (v, p) => { const r = C.staff(v, p); return { cost: r.cost, rows: [['Staff equivalents by year end', `${num(START.staff, 2)} → ${num(r.staff, 2)}`], ['Extra treatment sessions once all are in post', `${num(r.sessions, 1)} a week`]], model: [['Extra non-secondary practitioners per year', num(v.units)]] }; },
      eq: ['Price = program funding ÷ years ÷ positions', `30,400,000 ÷ 4 ÷ 35 = ${money(build.staffPrice(), 2)}, charged as A$217,143`],
      table: [
        ['Community team expansion, from 2024–25', 'A$30,400,000', SRC.budget],
        ['Length of the program', '4 years', SRC.budget],
        ['Positions funded', 'about 35', SRC.budget],
      ],
      model: 'New staff start evenly over the 52 weeks. Each gives 20 sessions a week, half of them for mental health, multiplied by the model’s technology factor (1.105 in July 2026).',
      notes: ['The program covers New South Wales. Spreading it evenly over four years, with every position full time, is an assumption.', 'Keeping these staff in later years costs the same amount again each year.'],
    },
    {
      id: 'online', sandbox: 'Online_technology_enabled_care_on_off', name: 'Online care', short: 'per package of online care', price: PRICE.online,
      lead: 'Buys therapist-supported online care. People come directly, or are sent on by a GP or Headspace.',
      inputs: [
        { id: 'perWeek', label: 'Direct places booked per week (0, or 100 to 300)', value: 100, min: 0, max: 300, step: 10 },
        { id: 'referrals', label: 'People referred online by GPs or Headspace this year', value: 1704, min: 0, max: 20000, step: 1, hint: '1,704 is the simulated number for 2026–27. It grows to about 11,200 in the third year.' },
      ],
      run: (v, p) => {
        const r = C.online(v, p);
        if (!r.allowed) return { error: 'Choose 0, or between 100 and 300 places a week.' };
        return { cost: r.cost, rows: [['Booked places, known at the start of the year', `${num(r.places)} × ${cents(p)} = ${money(r.booked)}`], ['Referred people, known only as the year unfolds', `${num(v.perWeek ? v.referrals : 0)} × ${cents(p)} = ${money(r.referred)}`]], model: [['Base online service capacity per week', num(v.perWeek)]] };
      },
      eq: ['Yearly cost = 52 × places per week × price + referred people × price', `Price = 226.22 × 103.64 ÷ 81.6025 = ${money(build.onlinePrice(), 2)}`],
      table: [
        ['MindSpot therapist-supported care, per user, 2020–21', 'A$226.22', link('https://www.health.gov.au/sites/default/files/documents/2022/09/independent-evaluation-of-supported-digital-mental-health-services-phase-2-final-report.pdf#page=139', 'Department of Health evaluation, Table 54')],
        ['Price index, 2020–21 average', '81.6025', SRC.cpi], ['Price index, September 2026', '103.64', SRC.cpi],
      ],
      extra: `<h4>Simulated cost over ten years, all other policies off</h4><div class="scroll"><table><thead><tr><th>Places per week</th><th>2026–27</th><th>2035–36</th><th>Booked, ten years</th><th>Referred, ten years</th><th>Total</th></tr></thead><tbody>
        <tr><td>100</td><td>A$1.98m</td><td>A$5.40m</td><td>A$14.94m</td><td>A$31.54m</td><td>A$46.48m</td></tr><tr><td>200</td><td>A$3.48m</td><td>A$6.81m</td><td>A$29.88m</td><td>A$31.08m</td><td>A$60.96m</td></tr><tr><td>300</td><td>A$4.97m</td><td>A$8.22m</td><td>A$44.82m</td><td>A$30.63m</td><td>A$75.45m</td></tr></tbody></table></div>`,
      model: 'The service ramps up over two years. The second part of the cost is produced by the model itself: opening the service makes GPs send people to it, and each of them uses a paid package.',
      notes: ['Booked places are paid for whether or not they are used.', 'Referred people are counted each time they enter, so one person can count more than once.', 'The range for the price is 30% below to 50% above the base.'],
    },
    {
      id: 'reengage', sandbox: 'Drain_Black_Hole_On_Off', name: 'Re-engaging people lost to services', short: 'per person brought back', price: PRICE.reengage,
      lead: 'Pays staff to find and contact people who have dropped out of care, and to hand them over to a service. The model calls this group the “Black Hole”.',
      inputs: [{ id: 'rate', label: 'Share brought back over the year (%), 0 to 15', value: 15, min: 0, max: 15, step: 0.5 }],
      run: (v, p) => { const r = C.reengage(v, p); return { cost: r.cost, rows: [['People lost to services, July 2026', num(START.blackHole)], ['People brought back', `about ${num(r.people)} a year, ${num(r.perWeek, 1)} a week`]], model: [['Black Hole drain, % per year', num(v.rate, 1)]] }; },
      eq: ['Yearly cost = people lost to services × share brought back × price', 'The price is provisional: A$1,000, with a range of A$800 to A$1,500'],
      table: [
        ['Staff cost per hour', 'A$104.19', link('https://www.health.nsw.gov.au/mentalhealth/resources/Publications/cls-hasi-eval-rpt.pdf#page=156', 'NSW Health, CLS-HASI evaluation, Table 15') + ', in 2026 prices'],
        ['Phone attempts', '3', link('https://swsphn.com.au/wp-content/uploads/2025/10/20250416MentalHealthGovernanceManualOP07V4.0.pdf#page=7', 'South Western Sydney PHN, p. 7')],
        ['Time per failed attempt', '10 minutes', link('https://www.ajmc.com/view/dec07-2687p652-660', 'Liu et al. 2007 (United States)')],
        ['Finding records, letter and notes', '15 minutes', OWN],
        ['Handing the person over to a service', '3 hours', link('https://research-management.mq.edu.au/ws/portalfiles/portal/62345051/Publisher%20version%20%28open%20access%29.pdf#page=5', 'Nielssen et al. 2015, MindSpot, p. 5')],
        ['People approached', '302', SRC.mcfall], ['With fairly reliable contact details', '189', SRC.mcfall], ['Who made, or agreed to make, an appointment', '48', SRC.mcfall],
        ['Made an appointment, with and without outreach', '27.5% and 7.1%', SRC.mcfall],
      ],
      extra: `<h4>A check on the size of the price</h4><p>Three calls of 10 minutes and 15 minutes of paperwork cost A$78.14 for each person approached. If 48 in 302 succeed, that is A$491.65 per success. Adding the three-hour handover (A$312.57) gives about <b>${money(build.blackHoleCheck())}</b>, close to the bottom of the range. This check does not set the price.</p>`,
      model: 'Each week the model moves this share of the people then lost to services. About 20% return to the community and 80% return to the distressed group, where they can seek care again.',
      notes: ['The calculator uses the July 2026 number for the whole year. In the model the number falls as people return, so the yearly count is a little lower.', 'The success figures come from a United States study. Local results are not known.'],
    },
    {
      id: 'headspace', sandbox: 'Headspace_for_young_people_on_off', name: 'Headspace for young people', short: 'per young person per year', price: PRICE.headspace,
      lead: 'Pays for young people in distress to attend a Headspace center for a year.',
      inputs: [{ id: 'share', label: 'Share of the target group attending (%), 5 to 20', value: 10, min: 5, max: 20, step: 1 }],
      run: (v, p) => { const r = C.headspace(v, p); return { cost: r.cost, rows: [['Target group, 25% of people in distress', num(r.target)], ['Young people attending', num(r.people)], ['Direct fall in attempts among people in distress', drop(r.multiplier)]], model: [['Group attending Headspace, %', num(v.share)]] }; },
      eq: ['Price = cost per visit in 2026 prices × visits per person per year', `234.45 × 103.64 ÷ 81.6025 × (22,667 ÷ 4,111) = ${money(build.headspacePrice(), 2)}`],
      table: [
        ['Cost per visit, 2020–21', 'A$234.45', link('https://static.cambridge.org/content/id/urn%3Acambridge.org%3Aid%3Aarticle%3AS2056472426121255/resource/name/S2056472426121255sup001.pdf#page=77', 'Nguyen et al., Table C2.1, Option A')],
        ['Visits in a year, five centers', '22,667', link('https://annualreport.cesphn.org.au/portfolio/mental-health/', 'Central and Eastern Sydney PHN annual report')], ['Young people seen, same centers', '4,111', link('https://annualreport.cesphn.org.au/portfolio/mental-health/', 'Central and Eastern Sydney PHN annual report')],
        ['Price index, 2020–21 average', '81.6025', SRC.cpi], ['Price index, September 2026', '103.64', SRC.cpi],
      ],
      model: 'Page and colleagues set the target group at 25% of people in distress, and assume attendance halves a young person’s attempts. Attempts in the distressed group are multiplied by 1 − 25% × share attending × 50%.',
      notes: ['Using the visit rate of central and eastern Sydney for Western Sydney is an assumption.', 'The calculator counts the target group in July 2026.', 'The range for the price is 25% below to 35% above the base.'],
    },
    {
      id: 'aftercare', sandbox: 'Post_suicide_attempt_assertive_aftercare_Off_On', name: 'Aftercare following an attempt', short: 'per place, 12 hours of support', price: PRICE.aftercare,
      lead: 'Books support for people in the weeks after a suicide attempt: 12 contacts of one hour each.',
      inputs: [budget(700000, 10000)],
      run: (v, p) => { const r = C.aftercare(v, p); return { cost: r.cost, rows: [['Places booked', num(r.n)], ['People surviving an attempt, at the July 2026 rate', `${num(r.eligible)} a year`], ['Share the money can cover', pct(r.funded)], ['Direct fall in attempts among people in distress, once rolled out', drop(r.multiplier)]], model: [['Assertive aftercare participation, at most', pct(r.share)]] }; },
      eq: ['Price = 12 hours × cost per hour', `12 × ${money(build.aftercareHour(), 2)} = ${money(build.aftercarePrice(), 2)}`],
      table: [
        ['Contacts per person', '12, of 60 minutes', SRC.ausppm + ', care profiles, row 313'],
        ['Share of hours by peer, vocational and degree-qualified staff', '10%, 70%, 20%', SRC.ausppm + ', workforce distribution'],
        ['Service hours per full-time year, same order', '1,287, 1,149, 1,149', SRC.ausppm + ', workforce hours'],
        ['Yearly pay, peer and vocational staff', 'A$82,388', link(NSW_PAY + '#page=28', 'NSW Health pay rates 2026, p. 28')], ['Yearly pay, degree-qualified staff', 'A$104,964', link(NSW_PAY + '#page=37', 'NSW Health pay rates 2026, p. 37')],
        ['Superannuation', '12%', SRC.super], ['Management costs', '20%', SRC.nmhspf],
      ],
      model: 'Coverage in any week is the smaller of two limits: the share the money can cover, and the model’s rollout curve, which reaches 80% after 104 weeks. Coverage moves more people from an attempt into supported recovery, and divides attempts in the distressed group by 1 + 20% × coverage.',
      notes: ['Places are paid for even if they are not used during rollout.', 'Treating each place as one person who takes part fully is an assumption.', 'The range for the price is 25% below to 35% above the base.'],
    },
    {
      id: 'hospital-to-home', sandbox: 'Mental_Health_Hospital_to_Home_service_on_off', name: 'Hospital to Home', short: 'per discharge supported', price: PRICE.h2h,
      lead: 'Buys support packages for people leaving psychiatric hospital care.',
      inputs: [budget(8668234, 1)],
      run: (v, p) => { const r = C.hospitalToHome(v, p); return { cost: r.cost, rows: [['Packages bought', num(r.n)], ['New people the service can take', `${num(r.perWeek, 1)} a week`], ['Discharges in the first week’s conditions', `${num(r.discharges, 1)} a week`], ['Average stay', r.n ? `${pct(r.stayCut)} shorter` : 'unchanged'], ['Flow from hospital to “lost to services”', r.recovery === 1 ? 'unchanged' : r.recovery < 1 ? `${pct(1 / r.recovery - 1)} higher` : `${pct(1 - 1 / r.recovery)} lower`]], model: [['Policy switch', r.n ? 'on' : 'off'], ['Implementation %', num(r.q * 100, 2)]], warn: r.n && r.recovery < 1 ? 'Below 40% coverage, the original model’s curve sends more people out of care than having no service.' : '' }; },
      eq: ['Packages N = budget ÷ price, rounded down. Weekly intake K = N ÷ 52', 'Coverage q = the largest share for which q × weekly discharges(q) ≤ K', `Price = 1,882.41 × 103.64 ÷ 79.78625 = ${money(build.h2hPrice(), 2)}`],
      table: [
        ['Peer-STOC program, per participant, middle scenario', 'A$1,882.41', link('https://www.health.nsw.gov.au/mentalhealth/professionals/Documents/peer-stoc-evaluation-final-report-2021.pdf#page=57', 'NSW Health evaluation, Table 1.19')],
        ['Price index, 2018–19 and 2019–20 average', '79.78625', SRC.cpi], ['Price index, September 2026', '103.64', SRC.cpi],
        ['People in hospital, July 2026', num(START.inpatients, 1), '2026 calibration'], ['Average stay', '4.089 weeks', '2026 calibration'],
      ],
      extra: '<h4>Why coverage has to be solved for</h4><p>Better coverage shortens stays, so more people leave hospital each week and more packages are needed. Weekly discharges are people in hospital ÷ (average stay × (1 − 25% × f)), where f is read from the model’s “Impact on LoS” curve at the same coverage. The model repeats this at every step, using the number then in hospital.</p>',
      model: 'The solved coverage is entered as Implementation %. Two of the original model’s curves then set the length of stay, and the split between recovery and being lost to services.',
      notes: ['With no packages the switch must be off. Switched on at 0%, the original model still changes where patients go.', 'Unused packages are not refunded or carried over.', 'Using a yearly cost per participant for one discharge is an assumption. A Western Sydney quote is still needed.'],
    },
    {
      id: 'helpline', sandbox: 'Suicide_helpline_and_call_back_service_on_off', name: 'Helpline and call-back', short: 'per person covered for the year', price: PRICE.helpline,
      lead: 'Pays for one crisis call and up to four professional call-backs for each person.',
      inputs: [budget(1000000, 10000)],
      run: (v, p) => { const r = C.helpline(v, p); return { cost: r.cost, rows: [['Packages bought', num(r.n)], ['People in distress, July 2026', num(START.distressed)], ['Direct fall in attempts among people in distress', drop(r.multiplier)]], model: [['Distressed population that will call, %', num(r.share * 100, 4)]] }; },
      eq: ['Price = crisis call + 4 × call-back', `Hour of counseling = 104,964 × 1.12 × 1.20 ÷ 1,149.2644 = ${money(build.helplineHour(), 2)}`, `Call-back = hour × 65 ÷ 60 = ${money(build.helplineCall(), 2)}`, `39 + 4 × ${num(build.helplineCall(), 2)} = ${money(build.helplinePrice(), 2)}`],
      table: [
        ['Crisis call', 'A$39', link('https://lifelinedirect.org.au/hunter/news/hunter-out-of-the-shadows-walk-suicide-prevention', 'Lifeline Direct')],
        ['Counselor yearly pay', 'A$104,964', link(NSW_PAY + '#page=37', 'NSW Health pay rates 2026, p. 37')], ['Superannuation', '12%', SRC.super], ['Management costs', '20%', SRC.nmhspf],
        ['Service hours per full-time year', '1,149.2644', SRC.ausppm + ', workforce hours'],
        ['Length of a call-back', '50 minutes', link('https://www.lifeline.org.au/sites/default/files/2025-11/lifeline-australia-fact-sheet-have-you-lost-someone-to-suicide-toolkit.pdf#page=4', 'Lifeline fact sheet, p. 4')], ['Notes after each call-back', '15 minutes', OWN],
        ['Call-backs reserved', '4', link('https://www.suicidecallbackservice.org.au/about-us/', 'Suicide Call Back Service')],
      ],
      model: `The share covered is packages ÷ people in distress at the start of the year, up to 40%. Attempts in the distressed group are multiplied by 1 − 11% × share. Both percentages are the default values of ${SRC.page}.`,
      notes: ['Repeat calls by the same person in a year count once.', 'The effect lasts only for the year that is paid for.', 'The package combines prices from different services. No provider sells it at this price, and a Western Sydney quote is still needed.'],
    },
    {
      id: 'gp-training', sandbox: 'GP_GK_Training_Off_On', name: 'GP training', short: 'per GP trained; A$180 per refresher', price: PRICE.gp,
      lead: 'Trains GPs to recognize suicide risk and refer people, then refreshes that training after three years or more.',
      inputs: [budget(30000, 100), { id: 'trained', label: 'GPs already trained (of 980)', value: 0, min: 0, max: 980, step: 1 }, { id: 'eligible', label: 'Of those, last trained three or more years ago', value: 0, min: 0, max: 980, step: 1 }],
      run: (v) => { const r = C.gp(v), done = v.trained + r.n; return { cost: r.cost, rows: [['First-time places open this year', num(r.places)], ['GPs trained for the first time', `${num(r.n)} × A$387.39`], ['GPs refreshed', `${num(r.r)} × A$180`], ['Returned to the yearly budget', money(r.left, 2)]], model: [['GP recognition rate if no skills had faded', `10% → ${pct(C.gpRecognition(done), 2)}`]] }; },
      eq: ['First training = 360 × 103.64 ÷ 96.3125 = ' + money(build.gpPrice(), 2), `Refresher = 387.39 × 3 ÷ 6.5 = ${money(build.gpRefresherEstimate(), 2)}, rounded to A$180`, 'First training is bought first, up to this year’s limit. What is left buys refreshers.'],
      table: [
        ['Advanced suicide prevention course, 2024 full price', 'A$360 for 6.5 hours', link('https://black-dog-institute.my.salesforce-sites.com/forms/bdi_EducationCourseRegister?courseId=a0R5c00000H9jCDEAZ', 'Black Dog Institute')],
        ['Refresher length', '3 hours', link('https://www.blackdoginstitute.org.au/wp-content/uploads/2024/10/Suicide-Prevention-Coaching-Session-Online_Web_2024.pdf', 'Black Dog Institute coaching session')],
        ['Price index, 2024 average', '96.3125', SRC.cpi], ['Price index, September 2026', '103.64', SRC.cpi],
        ['GPs in the region', '1,400', link('https://wentwest.com.au/wp-content/uploads/2025/12/2024_2025_WentWest-Annual-Review.pdf#page=6', 'WentWest annual review, p. 6')],
        ['Most who can be trained', '70%, or 980', link('https://www.sydney.edu.au/content/dam/corporate/documents/brain-and-mind-centre/01jun2021-2021-05-24-investing-for-impact-despite-uncertainty_final.pdf#page=16', 'University of Sydney 2021, p. 16')],
        ['Time between refreshers', '3 years', link('https://www.health.gov.au/sites/default/files/documents/2021/04/an-evidence-based-systems-approach-to-suicide-prevention-primary-health-networks-phns-guidance-on-planning-commissioning-and-monitoring.pdf#page=20', 'Australian Government guidance for PHNs')],
      ],
      model: 'The original model’s three-year uptake curve limits how many new GPs can train each year. The remaining skill of all trained GPs is added up (E), and the recognition rate becomes 10% × (1 + 50% × E ÷ 1,400). With all 980 at full skill it reaches 13.5%.',
      notes: ['Skills fade with a five-year time constant, so 54.9% remains after three years. A refresher restores half of what was lost. Both are assumptions.', 'The price covers the course only. Pay for GPs’ time and local program management are not included.', 'Every GP is assumed to see the same number of patients.'],
    },
    {
      id: 'sub-acute', sandbox: 'Sub_acute_community_Mx_of_severe_persistant_mental_disorder_on_off', name: 'Sub-acute community management', short: 'per person-year of support', price: PRICE.subacute,
      lead: 'Buys care coordination for people with severe, persistent mental illness. Support workers learn what each person needs, contact agencies and arrange follow-up.',
      inputs: [budget(3711604, 1)],
      run: (v, p) => {
        const r = C.subacute(v, p), full = v.budget > C.SUBACUTE_CAP * p;
        return { cost: r.cost, rows: [['Person-years of support bought', num(r.n, 1)], ['Strength, compared with the original model', pct(r.q)], ['Move from hospital to community treatment', `5% → ${pct(r.stepDown, 2)} a year`], ['Direct fall in the flow from vulnerable to distressed', drop(r.distressMultiplier)], ...(full ? [['Left for other policies', money(v.budget - r.cost)]] : [])],
          model: [['Policy switch', r.n ? 'on' : 'off'], ['Base to Non Sec Mpr', num(r.stepDownInput, 3)], ['Base Stress Reduction attributable to Community Services %', num(r.stressInput, 3)]] };
      },
      eq: ['Person-years N = budget ÷ price, up to 400. Strength q = N ÷ 400', 'Price = yearly government running cost ÷ participants, in 2026 prices', `(87,503 + 1,240,916) ÷ 100 × 103.64 ÷ 74.1875 = ${money(build.subacutePrice(), 2)}`],
      table: [
        ['Program management, 12 months', 'A$87,503', SRC.isaacs], ['Service coordination agencies, 12 months', 'A$1,240,916', SRC.isaacs],
        ['Participants', '100', 'Worked out from the same table: A$1,343,419 total yearly cost ÷ A$13,434.19 each'],
        ['One-off start-up cost', 'A$232,128, left out', SRC.isaacs],
        ['Price index, 2014–15 average', '74.1875', SRC.cpi], ['Price index, September 2026', '103.64', SRC.cpi],
        ['Average time between assessments', '50.8 weeks', link('https://researchmgt.monash.edu/ws/portalfiles/portal/282325350/281449329_oa.pdf#page=4', 'Isaacs et al. 2019, pp. 4–5')], ['New people each year', '408', OWN],
      ],
      extra: `<h4>What different amounts buy</h4><div class="scroll"><table><thead><tr><th>Person-years</th><th>Yearly cost</th><th>Strength</th><th>Hospital to community, per year</th><th>Fall in flow into distress</th></tr></thead><tbody>${[0, 100, 200, 300, 400].map((n) => { const r = C.subacute({ budget: n * PRICE.subacute.base }, PRICE.subacute.base); return `<tr><td>${n}</td><td>${n ? 'A$' + num(r.cost / 1e6, 2) + 'm' : 'A$0'}</td><td>${pct(r.q, 0)}</td><td>${pct(r.stepDown, 2)}</td><td>${pct(1 - r.distressMultiplier, 2)}</td></tr>`; }).join('')}</tbody></table></div>
        <h4>Why the limit is 400</h4><p>One person-year is 12 months of support for one person, or six months for two. If 408 people join each year and stay about 50.8 weeks, the service needs 408 × 50.8 ÷ 52 = 398.6 person-years, rounded to 400.</p>`,
      model: 'The original model has two effects at full strength: the yearly rate of moving from hospital to community treatment doubles from 5% to 10%, and the flow from vulnerable to distressed falls by 5%. Both are scaled by q. The switch only tests for zero, so half strength is set with the two inputs above and never by entering 0.5 in the switch.',
      notes: ['The price comes from one Partners in Recovery program in Gippsland, Victoria. A Western Sydney contract price is still needed.', 'The source gives no price year. 2014–15 is assumed.', 'Matching 400 person-years to the original model’s full effect, and scaling both effects in a straight line, are assumptions.', 'The price is taken to be the same from 0 to 400 person-years, using existing management. Staff, training, flexible funds and IT are included.', 'There is no rollout period. The strength stays the same all year and is set again from the next year’s budget.', 'People who continue from the year before are covered by the capacity bought this year.'],
    },
  ];

  const UNPRICED = ['Assessment capacity growth', 'Community infrastructure spending', 'Hospital staff and training', 'Community support programs'];

  /* ---------- page ---------- */

  const $ = (id) => document.getElementById(id);
  const state = {}; // what the visitor entered, by policy
  POLICIES.forEach((p) => { state[p.id] = { level: 'base', values: Object.fromEntries(p.inputs.map((i) => [i.id, i.value])) }; });
  const range = (p) => p.price.low ? `${cents(p.price.low)} to ${cents(p.price.high)}` : '';

  $('policyList').innerHTML = POLICIES.map((p) => `<li><a href="#${p.id}" data-id="${p.id}"><span>${p.name}</span><b>${cents(p.price.base)}</b><small>${p.short}</small></a></li>`).join('');
  $('unpriced').textContent = UNPRICED.join(', ') + '.';

  function show(id) {
    const p = POLICIES.find((q) => q.id === id) || POLICIES[0], s = state[p.id];
    document.querySelectorAll('#policyList a').forEach((a) => { if (a.dataset.id === p.id) a.setAttribute('aria-current', 'true'); else a.removeAttribute('aria-current'); });
    document.title = `${p.name} · Policies and costs · Stochastic Suicide Control`;
    const levels = p.price.low ? `<fieldset class="levels"><legend>Price used</legend>${[['low', 'Low'], ['base', 'Base'], ['high', 'High']].map(([k, t]) => `<label><input type="radio" name="level" value="${k}" ${s.level === k ? 'checked' : ''} />${t} <span>${cents(p.price[k])}</span></label>`).join('')}</fieldset>` : '';
    $('policy').innerHTML = `
      <h2 tabindex="-1">${p.name}</h2><p class="lead">${p.lead}</p>
      <dl class="facts"><div><dt>Price</dt><dd><b>${cents(p.price.base)}</b> ${p.short}</dd></div>${range(p) ? `<div><dt>Uncertainty range</dt><dd>${range(p)}</dd></div>` : ''}<div><dt>Status</dt><dd>${p.firm ? 'Settled in the study' : 'Provisional'}</dd></div></dl>
      <section class="calc" aria-labelledby="calcTitle"><h3 id="calcTitle">Work out a year</h3>
        <div class="inputs">${p.inputs.map((i) => `<label>${i.label}<input type="number" data-in="${i.id}" min="${i.min}" max="${i.max}" step="${i.step}" value="${s.values[i.id]}" />${i.hint ? `<small>${i.hint}</small>` : ''}</label>`).join('')}${levels}</div>
        <div id="out" aria-live="polite"></div></section>
      <section><h3>How the price is worked out</h3>${p.eq.map((e) => `<p class="eq">${e}</p>`).join('')}
        <div class="scroll"><table><thead><tr><th>Input</th><th>Value</th><th>Source</th></tr></thead><tbody>${p.table.map((r) => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</tbody></table></div>${p.extra || ''}</section>
      <section><h3>How the spending enters the model</h3><p>${p.model}</p><p><a class="to-sandbox" href="sandbox.html#path=${p.sandbox}">See its path through the model in the sandbox</a></p></section>
      <section><h3>Assumptions</h3><ul>${p.notes.map((n) => `<li>${n}</li>`).join('')}</ul></section>`;
    const out = () => {
      const bad = p.inputs.find((i) => { const v = s.values[i.id]; return !Number.isFinite(v) || v < i.min || v > i.max; });
      const r = bad ? { error: `${bad.label}: enter a number from ${num(bad.min)} to ${num(bad.max)}.` } : p.run(s.values, p.price[s.level]);
      const rows = (list) => list.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
      $('out').innerHTML = r.error ? `<p class="error">${r.error}</p>` : `<p class="cost"><span>Cost for the year</span><b>${money(r.cost, r.cost % 1 && r.cost < 1e6 ? 2 : 0)}</b><small>${pct(r.cost / C.ANNUAL_BUDGET)} of the A$30 million yearly budget</small></p><dl>${rows(r.rows)}</dl><h4>Entered in the model</h4><dl>${rows(r.model)}</dl>${r.cost > C.ANNUAL_BUDGET ? '<p class="error">This is more than the whole yearly budget.</p>' : ''}${r.warn ? `<p class="error">${r.warn}</p>` : ''}`;
    };
    $('policy').querySelectorAll('[data-in]').forEach((el) => { el.oninput = () => { s.values[el.dataset.in] = el.value === '' ? NaN : +el.value; out(); }; });
    $('policy').querySelectorAll('[name=level]').forEach((el) => { el.onchange = () => { s.level = el.value; out(); }; });
    out();
  }
  const fromHash = () => location.hash.slice(1);
  window.addEventListener('hashchange', () => { show(fromHash()); const h = $('policy').querySelector('h2'); h.focus({ preventScroll: true }); $('policy').scrollIntoView({ block: 'start' }); });
  show(fromHash());
})();

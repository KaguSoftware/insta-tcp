-- The app in ~/Applications. It stays in the Dock while insa-url runs: opening it again
-- shows the page, and quitting it stops everything. Keep this file plain ASCII.
property isReady : false
property isClosing : false

on runControl(verb)
	set pathFile to (POSIX path of (path to me)) & "Contents/Resources/control-path.txt"
	return do shell script "/bin/bash \"$(/bin/cat " & quoted form of pathFile & ")\" " & verb
end runControl

on run
	set isReady to false
	set isClosing to false
	try
		set progress total steps to -1
		set progress description to "Starting insa-url"
		set progress additional description to "The first start can take a minute."
		-- $PPID is this app, so that everything stops if the app disappears.
		runControl("start $PPID")
		repeat 240 times
			set answer to runControl("status")
			if answer is "ready" then
				set isReady to true
				exit repeat
			end if
			if answer is not "starting" then exit repeat
			delay 1
		end repeat
	on error problem number problemNumber
		-- -128 means the Stop button was pressed.
		if problemNumber is -128 then
			quit
		else
			showProblem(problem)
		end if
		return
	end try
	set progress total steps to 0
	set progress description to ""
	set progress additional description to ""
	if not isReady then showProblem(runControl("error"))
end run

on showProblem(details)
	set isClosing to true
	if details is "" then set details to "Please try opening insa-url again."
	activate
	display dialog "insa-url could not start." & return & return & details buttons {"OK"} default button "OK" with icon caution
	quit
end showProblem

on reopen
	if isReady then runControl("open")
end reopen

on idle
	if isReady and not isClosing then
		set answer to runControl("status")
		if answer is "stopped" then quit
		if answer is "failed" then
			set isReady to false
			showProblem("It stopped unexpectedly. Please open it again.")
		end if
	end if
	return 3
end idle

on quit
	set isClosing to true
	try
		runControl("stop")
	end try
	continue quit
end quit
